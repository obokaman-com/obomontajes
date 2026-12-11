// `@render/Montage`: the render's composition (render/src/Montage.tsx), which Vite bundles into the live preview
// (vite.config.ts). This app is checked as nodenext, which render/src's extensionless imports don't follow, so tsc gets
// its type from here and the props from the render's own types; the render checks its code itself.
import type { FC } from "react";
import type { MontageProps } from "../../render/src/types.ts";

export declare const Montage: FC<MontageProps>;
