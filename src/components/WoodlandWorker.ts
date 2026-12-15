import { sampleWoodland, type WoodlandInput } from "./utils/WoodlandSamples";

self.onmessage = ({ data }: MessageEvent<WoodlandInput>) => {
  const points = sampleWoodland(data);
  self.postMessage(points, { transfer: [points.buffer] });
};
