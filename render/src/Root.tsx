import React from "react";
import { CalculateMetadataFunction, Composition } from "remotion";
import { Montage } from "./Montage";
import { MontageProps } from "./types";

const defaults: MontageProps = {
  fps: 30, width: 960, height: 540, durationInFrames: 30, audio: "", items: [], titles: [], style: {}, pairGap: 4,
};

const metadata: CalculateMetadataFunction<MontageProps> = ({ props }) => ({
  fps: props.fps,
  width: props.width,
  height: props.height,
  durationInFrames: props.durationInFrames,
});

export const Root: React.FC = () => (
  <Composition
    id="Montage"
    component={Montage}
    defaultProps={defaults}
    calculateMetadata={metadata}
    fps={30}
    width={960}
    height={540}
    durationInFrames={30}
  />
);
