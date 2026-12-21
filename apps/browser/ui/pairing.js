// The small pairing window of T-Agent Browser (item 2.2): shows whether the browser is paired and online, takes a typed code, and forgets a pairing.
// It talks to the main process only through window.tagentPairing (main/pairing-preload.js). English only: the app has no Chinese layer yet.
(function () {
  var api = window.tagentPairing;
  var $ = function (id) { return document.getElementById(id); };
  var TEXT = {
    'not-paired': 'Not paired with T-Agent',
    'no-engine': 'T-Agent is not running on this computer',
    connecting: 'Connecting to T-Agent',
    online: 'Connected to T-Agent',
    refused: 'The connection to T-Agent was lost, trying again',
    unsupported: 'This T-Agent speaks another protocol',
    off: 'The connection is switched off in this run'
  };
  var ERRORS = {
    PAIR_CODE_INVALID: 'That code is not valid or has expired. Make a new one in T-Agent and try again.',
    NO_ENGINE: 'T-Agent is not running on this computer.',
    PAIRING_UNREACHABLE: 'T-Agent did not answer. Try again in a moment.',
    BRIDGE_OFF: 'The connection to T-Agent is switched off in this run.'
  };
  function draw(state) {
    var online = state.status === 'online';
    $('text').textContent = (TEXT[state.status] || state.status) + (online && state.serverName ? ' (' + state.serverName + ')' : '');
    $('dot').className = online ? 'online' : state.status === 'connecting' ? 'connecting' : state.status === 'not-paired' ? '' : 'bad';
    $('pairBox').hidden = state.paired;
    $('pairedBox').hidden = !state.paired;
    if (state.error && !state.paired) { $('message').textContent = state.error; $('message').className = ''; }
  }
  function say(text, ok) { var box = $('message'); box.textContent = text; box.className = ok ? 'ok' : ''; }
  async function pair() {
    var code = $('code').value;
    $('pair').disabled = true;
    say('Pairing...', true);
    try {
      var answer = await api.pair(code);
      if (answer.ok) { say('Paired.', true); $('code').value = ''; } else say(ERRORS[answer.code] || answer.message || 'Pairing failed.', false);
    } catch (e) { say('Pairing failed.', false); }
    $('pair').disabled = false;
    draw(await api.state());
  }
  $('pair').addEventListener('click', pair);
  $('code').addEventListener('keydown', function (event) { if (event.key === 'Enter') pair(); });
  $('forget').addEventListener('click', async function () { draw(await api.unpair()); say('', true); });
  api.onState(draw);
  api.state().then(draw);
  $('code').focus();
})();
