// The page shell's door to the shared passkey codec (public/js/passkey-codec.js, also the login page's `window.TAPasskey`): one file, so the login page
// and the Settings card convert base64url and WebAuthn objects the same way. esbuild bundles the CommonJS export into the Settings chunk.
import codec from '../../public/js/passkey-codec.js';

export const { toBuffer, fromBuffer, creationOptions, requestOptions, creationResult, assertionResult, supported, cancelled } = codec;
