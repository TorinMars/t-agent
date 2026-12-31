# Browser sites

> Part of the T-Agent design document. The index of all parts is [DESIGN.md](../../DESIGN.md).

**In this file:** The site of an address in the browser extension (the registrable domain by the Public Suffix List, IP addresses and single-label hosts, the generated `psl-data.js`) and the step texts the panel shows for a command.

The site of an address in the browser extension, and the step texts the panel shows for a command (the gate that uses both is in [browser-permissions.md](browser-permissions.md)).

## Sites

The site of an address is computed by `siteOf(url)` in `extensions/chrome/site.js` and returns `{ key, label, host, scheme }`, or `null` when the address is not `http(s)` (`about:blank`, `chrome://`, `file://` and the like: the tab is not scriptable anyway).

- **Domain names** (two or more labels): the registrable domain, that is the public suffix plus one label, by the Public Suffix List algorithm (longest matching rule wins, `*.` wildcard rules, `!` exception rules, no matching rule means the rule `*`). The ICANN and the private sections are both used, so `alice.github.io` and `bob.github.io` are different sites, and `a.b.github.io` is the site `b.github.io`. `key` is `<scheme>://<registrable domain>`; the port is not part of it. `label` is the registrable domain, with `http://` in front for an `http` site.
- A host that is itself a public suffix (`github.io`, `co.uk`) is its own site.
- **IP addresses** (IPv4, and IPv6 in brackets) and **single-label hosts** (`localhost`, an intranet name): `key` is `<scheme>://<host>[:port]` and the port counts, because different programs live on the ports of one host. `app.localhost` has two labels and no rule, so it is its own site.
- `https://x` and `http://x` are different sites. The host is lower case and has no trailing dot; Chrome gives IDN hosts as punycode and a unicode host is converted by `new URL`.
- `inSites(url, sites)` is true when the site key of the address is in the array.
- The list: `lib/browser-shared/psl-data.js` (copied to `extensions/chrome/`) exports `PSL`, the rules of `public_suffix_list.dat` as one string (about 10 500 rules, about 150 KB; limit 250 KB), ASCII only (punycode), joined by a space, with a header giving the source, the list's own version date and its commit. It is parsed into a `Set` on first use. Generate it with `node scripts/build-psl.js [path or URL of the .dat] [output]` (no argument downloads from publicsuffix.org); the output is deterministic. To refresh, run the script again and commit the file; a stale list only makes some newly listed hosted sites share a site. The tests use the generated file and need no network.

## Step texts

`stepOf(method, params, info)` in `extensions/chrome/steps.js` returns `{ key, args }` and `stepText(step)` returns the English sentence for the step list (`stepImperative(step)` returns the imperative for the list of decisions, for example `Click “Send invoice”`, `Upload 2 files`, `Go to partner.example`). `info.name` is the accessible name of the target; it is collapsed to single spaces, cut to 40 characters followed by `…` and placed in typographic quotes. Typed text, key characters, values, URLs and scripts are never part of a step: only the site label, a count, an HTTP method name, a named key (Enter, Tab, Escape, the arrow keys) and the cut name. Without a name the sentence has a plain form (`Clicking on the page`, `Typing`, `Pointing at the page`, `Choosing an option`, `Checking a box`, `Dragging an item`). A command that is not in the table reads `Running a command`.
