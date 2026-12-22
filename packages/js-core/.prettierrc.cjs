// packages/js-core/.prettierrc.cjs
// eslint-disable-next-line @typescript-eslint/no-require-imports -- CJS config file
const base = require("../config-prettier/prettier-preset");

module.exports = {
  ...base,
  plugins: ["@trivago/prettier-plugin-sort-imports"],

  importOrder: [
    "^vitest$", // 1️⃣ vitest first
    // 2️⃣ then a suite's shared `vi.mock` calls: they only apply to modules imported after them
    String.raw`^\.\/__mocks__\/.*-setup$`,
    "<THIRD_PARTY_MODULES>", // 3️⃣ then other externals
    "^@/.*$", // 4️⃣ then anything under @/
    String.raw`^\.\/__mocks__\/.*$`, // 5️⃣ then anything else under ./__mocks__/
    "^[./]", // 6️⃣ finally all other relative imports
  ],
  importOrderSortSpecifiers: true,
};
