import { Session } from './session';
import type { Request } from './session';

// The interpreter's Web Worker: OCaml programs never block the page.
const session = new Session((response) => postMessage(response));
addEventListener('message', (event: MessageEvent<Request>) => { void session.handle(event.data); });
