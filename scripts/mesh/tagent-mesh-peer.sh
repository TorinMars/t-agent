#!/usr/bin/env bash
# T-Agent private network: the hub-side peer manager. Installed on the VPS as
# /usr/local/sbin/tagent-mesh-peer and run by sshd for the restricted control key
# (authorized_keys: restrict,command="/usr/local/sbin/tagent-mesh-peer"). It reads
# SSH_ORIGINAL_COMMAND and allows only: info | list | add <pubkey> <ip>/32 [route ...] | remove <pubkey>.
# See "The hub script" in docs/design/private-network.md.
set -euo pipefail

IFACE="${MESH_IFACE:-tagent0}"
CONF_DIR="${MESH_CONF_DIR:-/etc/wireguard}"
BASE="$CONF_DIR/$IFACE.base"          # [Interface] section, holds the private key
PEERS="$CONF_DIR/$IFACE.peers"        # one line per peer: <pubkey> <ip>/32 [routes...]
CONF="$CONF_DIR/$IFACE.conf"          # generated: base + [Peer] blocks
WG="${MESH_WG:-wg}"
WGQUICK="${MESH_WGQUICK:-wg-quick}"
IPBIN="${MESH_IP:-ip}"
LOGGER="${MESH_LOGGER:-logger}"
HUB_PORT="${MESH_PORT:-13820}"
SUBNET="${MESH_SUBNET:-10.8.8.0/24}"
HUB_IP="${MESH_HUB_IP:-10.8.8.1}"
MAX_ROUTES=8

fail() { echo "error: $*" >&2; exit 2; }

valid_pubkey() { [[ "$1" =~ ^[A-Za-z0-9+/]{43}=$ ]]; }

ip_to_int() {
  local IFS=. a b c d
  read -r a b c d <<<"$1"
  echo $(( (a << 24) | (b << 16) | (c << 8) | d ))
}

valid_ipv4() {
  local ip="$1"
  [[ "$ip" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  local i
  for i in 1 2 3 4; do (( 10#${BASH_REMATCH[$i]} <= 255 )) || return 1; done
  return 0
}

# Strip leading zeros so 010 is not read as octal anywhere.
norm_ipv4() { local IFS=. a b c d; read -r a b c d <<<"$1"; echo "$((10#$a)).$((10#$b)).$((10#$c)).$((10#$d))"; }

valid_member_ip() {   # inside 10.8.8.0/24, not .0 .1 .255
  valid_ipv4 "$1" || return 1
  local n; n="$(norm_ipv4 "$1")"
  [[ "$n" == "$1" ]] || return 1
  [[ "$n" =~ ^10\.8\.8\.([0-9]+)$ ]] || return 1
  local last="${BASH_REMATCH[1]}"
  (( last != 0 && last != 1 && last != 255 ))
}

cidr_range() {   # prints "start end" as integers
  local ip="${1%/*}" len="${1#*/}"
  local n; n="$(ip_to_int "$ip")"
  local mask=$(( len == 0 ? 0 : (0xFFFFFFFF << (32 - len)) & 0xFFFFFFFF ))
  local start=$(( n & mask ))
  echo "$start $(( start | (~mask & 0xFFFFFFFF) ))"
}

valid_cidr() {
  [[ "$1" =~ ^([0-9.]+)/([0-9]{1,2})$ ]] || return 1
  local ip="${BASH_REMATCH[1]}" len="${BASH_REMATCH[2]}"
  valid_ipv4 "$ip" || return 1
  [[ "$(norm_ipv4 "$ip")" == "$ip" ]] || return 1
  (( 10#$len <= 32 )) || return 1
  [[ "$len" == "$((10#$len))" ]] || return 1
  local s e; read -r s e <<<"$(cidr_range "$1")"
  (( s == $(ip_to_int "$ip") )) || return 1       # no host bits set
  return 0
}

overlaps() {   # overlaps A B (both valid cidrs)
  local as ae bs be
  read -r as ae <<<"$(cidr_range "$1")"
  read -r bs be <<<"$(cidr_range "$2")"
  (( as <= be && bs <= ae ))
}

private_route() {   # inside 10/8, 172.16/12 or 192.168/16, and not larger than those
  local c
  for c in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do
    local s e rs re
    read -r s e <<<"$(cidr_range "$c")"
    read -r rs re <<<"$(cidr_range "$1")"
    (( rs >= s && re <= e )) && return 0
  done
  return 1
}

valid_route() {
  valid_cidr "$1" || return 1
  private_route "$1" || return 1
  overlaps "$1" "$SUBNET" && return 1
  overlaps "$1" "10.2.0.0/22" && return 1
  overlaps "$1" "198.18.0.0/16" && return 1
  local len="${1#*/}"
  (( len >= 8 )) || return 1
  return 0
}

log_change() { "$LOGGER" -t tagent-mesh "$*" || true; }

read_peers() { [[ -f "$PEERS" ]] && grep -v '^[[:space:]]*$' "$PEERS" || true; }

short() { echo "${1:0:8}"; }

write_conf() {   # regenerate CONF from BASE + PEERS, atomically
  local tmp; tmp="$(mktemp "$CONF_DIR/.$IFACE.XXXXXX")"
  chmod 600 "$tmp"
  cat "$BASE" > "$tmp"
  local line
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    local pk ip rest
    read -r pk ip rest <<<"$line"
    local allowed="$ip"
    local r
    for r in $rest; do allowed="$allowed, $r"; done
    printf '\n[Peer]\n# tagent-mesh member\nPublicKey = %s\nAllowedIPs = %s\n' "$pk" "$allowed" >> "$tmp"
  done < <(read_peers)
  mv -f "$tmp" "$CONF"
}

apply() {   # apply CONF to the running interface; fix kernel routes
  local old_routes="$1"
  "$WG" syncconf "$IFACE" <("$WGQUICK" strip "$IFACE")
  local r
  local new_routes; new_routes="$(all_routes)"
  for r in $new_routes; do "$IPBIN" route replace "$r" dev "$IFACE" || true; done
  for r in $old_routes; do
    if ! grep -qxF "$r" <<<"$new_routes"; then "$IPBIN" route del "$r" dev "$IFACE" 2>/dev/null || true; fi
  done
}

all_routes() {   # every AllowedIPs entry of every peer (includes the /32)
  local line pk ip rest r
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    read -r pk ip rest <<<"$line"
    echo "$ip"
    for r in $rest; do echo "$r"; done
  done < <(read_peers)
}

cmd_info() {
  local pub; pub="$("$WG" show "$IFACE" public-key)"
  printf '{"publicKey":"%s","port":%s,"subnet":"%s","address":"%s"}\n' "$pub" "$HUB_PORT" "$SUBNET" "$HUB_IP"
}

cmd_list() {
  local dump; dump="$("$WG" show "$IFACE" dump 2>/dev/null || true)"
  local out="[" first=1 line
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    local pk ip rest
    read -r pk ip rest <<<"$line"
    local hs=0 rx=0 tx=0 endpoint=""
    if [[ -n "$dump" ]]; then
      local row
      row="$(awk -v k="$pk" 'NR>1 && $1==k {print $3 " " $5 " " $6 " " $7; exit}' <<<"$dump")"
      if [[ -n "$row" ]]; then
        local ep
        read -r ep hs rx tx <<<"$row"
        [[ "$ep" == "(none)" ]] || endpoint="$ep"
      fi
    fi
    local routes="" r
    for r in $rest; do routes="${routes:+$routes,}\"$r\""; done
    [[ $first == 1 ]] || out+=","
    first=0
    out+="{\"publicKey\":\"$pk\",\"address\":\"${ip%/32}\",\"routes\":[${routes}],\"latestHandshake\":${hs:-0},\"rx\":${rx:-0},\"tx\":${tx:-0},\"endpoint\":\"$endpoint\"}"
  done < <(read_peers)
  echo "$out]"
}

cmd_add() {
  (( $# >= 2 )) || fail "usage: add <pubkey> <ip>/32 [route ...]"
  local pk="$1" cidr="$2"; shift 2
  valid_pubkey "$pk" || fail "bad public key"
  [[ "$cidr" == */32 ]] || fail "address must be <ip>/32"
  local ip="${cidr%/32}"
  valid_member_ip "$ip" || fail "address must be inside $SUBNET and not .0, .1 or .255"
  (( $# <= MAX_ROUTES )) || fail "at most $MAX_ROUTES routes"
  local r seen=" "
  for r in "$@"; do
    valid_route "$r" || fail "bad route: $r"
    [[ "$seen" != *" $r "* ]] || fail "duplicate route: $r"
    seen+="$r "
  done
  local line lpk lip rest
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    read -r lpk lip rest <<<"$line"
    if [[ "$lip" == "$cidr" && "$lpk" != "$pk" ]]; then fail "address $ip is used by another member"; fi
  done < <(read_peers)
  local old_routes; old_routes="$(all_routes)"
  local tmp; tmp="$(mktemp "$CONF_DIR/.$IFACE.peers.XXXXXX")"
  { read_peers | awk -v k="$pk" '$1 != k'; echo "$pk $cidr $*" | sed 's/ *$//'; } > "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$PEERS"
  write_conf
  apply "$old_routes"
  log_change "add peer $(short "$pk") $ip routes=$#"
  echo '{"ok":true}'
}

cmd_remove() {
  (( $# == 1 )) || fail "usage: remove <pubkey>"
  valid_pubkey "$1" || fail "bad public key"
  local old_routes; old_routes="$(all_routes)"
  local tmp; tmp="$(mktemp "$CONF_DIR/.$IFACE.peers.XXXXXX")"
  read_peers | awk -v k="$1" '$1 != k' > "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$PEERS"
  write_conf
  apply "$old_routes"
  log_change "remove peer $(short "$1")"
  echo '{"ok":true}'
}

main() {
  local cmdline="${SSH_ORIGINAL_COMMAND:-$*}"
  # Only plain words: no shell metacharacters ever get this far.
  [[ "$cmdline" =~ ^[A-Za-z0-9+/=.\ _-]*$ ]] || fail "bad characters"
  # shellcheck disable=SC2206
  local -a words=($cmdline)
  (( ${#words[@]} > 0 )) || fail "no command"
  local verb="${words[0]}"
  local -a args=("${words[@]:1}")
  case "$verb" in
    info)   (( ${#args[@]} == 0 )) || fail "info takes no arguments"; cmd_info ;;
    list)   (( ${#args[@]} == 0 )) || fail "list takes no arguments"; cmd_list ;;
    add)    cmd_add ${args[@]+"${args[@]}"} ;;
    remove) cmd_remove ${args[@]+"${args[@]}"} ;;
    *)      fail "unknown command" ;;
  esac
}

# A lock so two requests never write the files at once.
if [[ -z "${MESH_NO_LOCK:-}" ]]; then
  exec 9>"${MESH_LOCK:-/run/tagent-mesh-peer.lock}"
  flock 9
fi
main "$@"
