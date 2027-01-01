import { z } from 'zod';

const status = z.enum(['ok', 'error']);
const message = z.object({ status, message: z.string() });

export const healthResponse = z.union([
    z.object({ status }),
    z.object({
        database: message,
        schema: z.discriminatedUnion('status', [
            z.object({ status: z.literal('ok'), details: z.object({ sites: z.number(), energyDays: z.number() }) }),
            z.object({ status: z.literal('error'), message: z.string() }),
            z.object({ status: z.literal('unknown'), details: z.object({}) }),
        ]),
        tesla: message,
        env: z.object({ status, details: z.object({ hasDbUrl: z.boolean(), nodeEnv: z.string().optional() }) }),
    }),
]);

export type HealthResponse = z.infer<typeof healthResponse>;
export type Diagnostics = Extract<HealthResponse, { database: unknown }>;
