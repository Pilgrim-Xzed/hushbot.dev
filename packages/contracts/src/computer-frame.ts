import * as z from "zod";

export const COMPUTER_FRAME_MAX_BYTES = 8 * 1024 * 1024;
/** The screen's own width: a view wider than 1440 device pixels gets the pixels as they are. */
export const COMPUTER_FRAME_MAX_WIDTH = 1920;
/** The longest a frame request may hold for a change; the control server caps it the same. */
export const COMPUTER_FRAME_WAIT_MAX_MS = 10_000;

const revision = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const dimension = z.number().int().min(1).max(16_384);

export const ComputerFrameRequestSchema = z.strictObject({
  after: revision.optional(),
  maxWidth: z.number().int().min(1).max(COMPUTER_FRAME_MAX_WIDTH).optional(),
  /** Hold until the screen differs from `after`, this long at most; absent asks for the screen now. */
  waitMs: z.number().int().min(0).max(COMPUTER_FRAME_WAIT_MAX_MS).optional(),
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
