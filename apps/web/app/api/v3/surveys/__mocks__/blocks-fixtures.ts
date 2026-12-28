import { type TV3PublicBlock } from "../blocks";

export const block = (id: string, name = id): TV3PublicBlock => ({
  id,
  name,
  elements: [{ id: `${id}-el`, type: "openText", headline: { "en-US": name }, required: false }],
});
