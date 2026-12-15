const sharedRules = require("../../.dependency-cruiser.shared.cjs");

module.exports = {
  forbidden: sharedRules(),
  options: {
    parser: "swc",
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^src/(fixtures|workerd)/" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "bun", "default"] },
  },
};
