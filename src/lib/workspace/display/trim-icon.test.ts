import { describe, expect, it } from "vitest";

import { opaqueBounds, rasterSize, squareAround } from "@/lib/workspace/display/trim-icon";

/** An RGBA picture, opaque only at the given points. */
function picture({ width, height, opaque }: { width: number; height: number; opaque: number[][] }) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (const [x, y] of opaque) {
    pixels[(y * width + x) * 4 + 3] = 255;
  }

  return {
    pixels,
    width,
    height
  };
}

describe("trimming a project icon", () => {
  it("bounds what is not fully transparent", () => {
    const padded = picture({
      width: 8,
      height: 8,
      opaque: [
        [2, 3],
        [5, 4]
      ]
    });
    expect(opaqueBounds(padded)).toEqual({
      left: 2,
      top: 3,
      width: 4,
      height: 2
    });
    expect(
      opaqueBounds(
        picture({
          width: 4,
          height: 4,
          opaque: []
        })
      )
    ).toBeUndefined();
  });

  it("squares the bounds around their centre", () => {
    expect(
      squareAround({
        left: 2,
        top: 3,
        width: 4,
        height: 2
      })
    ).toEqual({
      left: 2,
      top: 2,
      side: 4
    });
  });

  it("measures a vector large, a huge raster capped and a small raster as it is", () => {
    const measured = [
      {
        width: 24,
        height: 12,
        isVector: true
      },
      {
        width: 0,
        height: 0,
        isVector: true
      },
      {
        width: 2048,
        height: 2048,
        isVector: false
      },
      {
        width: 44,
        height: 44,
        isVector: false
      }
    ].map(size => rasterSize(size).width);
    expect(measured).toEqual([256, 256, 512, 44]);
  });
});
