// The one place the app imports zod from, so its configuration runs before any schema is built.

import { z } from "zod";

// PADE's CSP (`script-src 'self'`, no 'unsafe-eval') blocks the `new Function` probe zod runs on its first
// object-schema build
z.config({ jitless: true });

export { z };
