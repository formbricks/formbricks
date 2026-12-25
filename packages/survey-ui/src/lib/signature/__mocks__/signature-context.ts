import { vi } from "vitest";
import type { SignatureContext2D } from "../signature-draw";

export const createSignatureContext = () => {
  const measureText = vi.fn<SignatureContext2D["measureText"]>();
  vi.mocked(measureText, { partial: true }).mockReturnValue({ width: 100 });
  return {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    lineCap: "butt",
    lineJoin: "miter",
    font: "",
    textAlign: "start",
    textBaseline: "alphabetic",
    fillRect: vi.fn<SignatureContext2D["fillRect"]>(),
    clearRect: vi.fn<SignatureContext2D["clearRect"]>(),
    beginPath: vi.fn<SignatureContext2D["beginPath"]>(),
    moveTo: vi.fn<SignatureContext2D["moveTo"]>(),
    lineTo: vi.fn<SignatureContext2D["lineTo"]>(),
    quadraticCurveTo: vi.fn<SignatureContext2D["quadraticCurveTo"]>(),
    arc: vi.fn<SignatureContext2D["arc"]>(),
    stroke: vi.fn<() => void>(),
    fill: vi.fn<() => void>(),
    fillText: vi.fn<SignatureContext2D["fillText"]>(),
    measureText,
  } satisfies SignatureContext2D;
};
