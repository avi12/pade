import { z } from "@/lib/zod";

/** What a headroom keeps free. */
export const HeadroomResource = z.enum(["memory", "cpu"]);

export type HeadroomResource = z.infer<typeof HeadroomResource>;

/** How much of the machine is in use right now (`platform/system_load.rs`). */
export const SystemLoad = z.object({
  /** Physical memory in use, as a whole percent. */
  memoryUsedPercent: z.number(),
  /** CPU busy since the previous reading; null on the first, which has none to
   *  compare with. */
  cpuBusyPercent: z.number().nullable()
});

export type SystemLoad = z.infer<typeof SystemLoad>;
