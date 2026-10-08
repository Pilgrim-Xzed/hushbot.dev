import * as z from "zod";

export const COMPUTER_FRAME_MAX_BYTES = 8 * 1024 * 1024;
export const COMPUTER_FRAME_MAX_WIDTH = 1440;

const revision = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const dimension = z.number().int().min(1).max(16_384);

export const ComputerFrameRequestSchema = z.strictObject({
  after: revision.optional(),
  maxWidth: z.number().int().min(1).max(COMPUTER_FRAME_MAX_WIDTH).optional(),
});

/** Dimensions describe the encoded canvas; screen dimensions remain input coordinates. */
export const ComputerFrameMetaSchema = z
  .strictObject({
    revision,
    width: z.number().int().min(1).max(COMPUTER_FRAME_MAX_WIDTH),
    height: dimension,
    screen: z.strictObject({ width: dimension, height: dimension }),
    patch: z
      .strictObject({
        base: revision,
        x: z.number().int().min(0),
        y: z.number().int().min(0),
        width: dimension,
        height: dimension,
      })
      .optional(),
  })
  .refine(
    ({ width, height, screen, patch }) =>
      width <= screen.width &&
      height <= screen.height &&
      (!patch || (patch.x + patch.width <= width && patch.y + patch.height <= height)),
    "Frame dimensions or patch exceed the screen",
  );

export type ComputerFrameRequest = z.infer<typeof ComputerFrameRequestSchema>;
export type ComputerFrameMeta = z.infer<typeof ComputerFrameMetaSchema>;
