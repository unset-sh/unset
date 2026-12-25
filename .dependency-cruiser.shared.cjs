const paths = (allow) => allow.map(({ path }) => path);

const otherApp = (name, allow) => [
  {
    name,
    severity: "error",
    comment: "An app reaches another app's files only through that app's package exports.",
    from: { pathNot: ["^\\.\\./", ...paths(allow)] },
    to: { dependencyTypes: ["local"], dependencyTypesNot: ["aliased"], path: "^\\.\\./[^./]" },
  },
  {
    name,
    severity: "error",
    comment: "An app reaches another app's files only through that app's package exports.",
    from: { path: "^apps/([^/]+)/", pathNot: paths(allow) },
    to: { dependencyTypes: ["local"], dependencyTypesNot: ["aliased"], path: "^apps/", pathNot: "^apps/$1/" },
  },
  {
    name,
    severity: "error",
    comment: "Nothing outside apps/ reaches into an app's files.",
    from: { pathNot: ["^apps/", ...paths(allow)] },
    to: { dependencyTypes: ["local"], dependencyTypesNot: ["aliased"], path: "^apps/" },
  },
];

const packagesByName = (name, allow) => [
  {
    name,
    severity: "error",
    comment: "A package is imported by its name, so only its exports are reachable.",
    from: { pathNot: ["^\\.\\./", ...paths(allow)] },
    to: { dependencyTypes: ["local"], dependencyTypesNot: ["aliased"], path: "^(\\.\\./)+packages/" },
  },
  {
    name,
    severity: "error",
    comment: "A package is imported by its name, so only its exports are reachable.",
    from: { path: "^packages/([^/]+)/", pathNot: paths(allow) },
    to: { dependencyTypes: ["local"], dependencyTypesNot: ["aliased"], path: "^packages/", pathNot: "^packages/$1/" },
  },
  {
    name,
    severity: "error",
    comment: "A package is imported by its name, so only its exports are reachable.",
    from: { pathNot: ["^packages/", ...paths(allow)] },
    to: { dependencyTypes: ["local"], dependencyTypesNot: ["aliased"], path: "^packages/" },
  },
];

module.exports = function sharedRules({ circular = [], unresolvable = [], crossApp = [], packagePaths = [] } = {}) {
  return [
    {
      name: "no-circular",
      severity: "error",
      comment: "A cycle that exists at run time; cycles made only of type imports vanish when Bun strips them.",
      from: { pathNot: paths(circular) },
      to: { circular: true, viaOnly: { dependencyTypesNot: ["type-only"] } },
    },
    {
      name: "not-to-unresolvable",
      severity: "error",
      comment: "An import that resolves to nothing is a typo or a package the workspace does not list.",
      from: {},
      to: { couldNotResolve: true, pathNot: paths(unresolvable) },
    },
    ...otherApp("no-other-app", crossApp),
    ...packagesByName("packages-by-name", packagePaths),
  ];
};

/** The whole configuration of a small app that Bun runs: the shared rules, and `options` of its own. */
module.exports.bunApp = (options = {}) => ({
  forbidden: module.exports(),
  options: {
    parser: "swc",
    doNotFollow: { path: "node_modules" },
    ...options,
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "bun", "default"] },
  },
});
