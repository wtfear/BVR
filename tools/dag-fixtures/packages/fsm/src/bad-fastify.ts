// VIOLATION: fsm must not import an HTTP framework (C2:L212).
import fastify from 'fastify';
export const app = fastify;
