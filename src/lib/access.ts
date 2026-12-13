import type { Access, PayloadRequest } from 'payload'

/**
 * Doar utilizatorii adminului (colecția `users`). Când clienții vor avea cont
 * (F4), `Boolean(req.user)` ar lăsa orice client să citească toate comenzile;
 * accesul clientului la datele lui se adaugă explicit, separat.
 */
export const isStaff = (req: PayloadRequest) => req.user?.collection === 'users'
export const staffOnly: Access = ({ req }) => isStaff(req)
