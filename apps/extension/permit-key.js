// The public key that permits are checked against. A permit is what the Realtime Fetch API signs
// when it counts one page on the user's account; the extension reads a page only with a valid,
// unused permit, so a page cannot be read through this extension without being counted.
//
// This is the key of the hosted service (api.realtimefetch.com). If you run your own server
// (SELF_HOST.md), load the extension unpacked with your server's public key here, as a JWK, or
// with `null` to read without permits.
export const PERMIT_KEY = {"kty":"EC","crv":"P-256","x":"3agVRGfsPZdnghJY3SaJm2HXrJBU3cIFJq07amAl6WY","y":"HynvEgVxFkre4qnufnN5CYte8JiYHCLU_F8fFmMV4G4"};
