import { createMathPlugin, math } from "@streamdown/math";
import "katex/dist/katex.min.css";

export const chat = math;
export const file = createMathPlugin({ singleDollarTextMath: true });
