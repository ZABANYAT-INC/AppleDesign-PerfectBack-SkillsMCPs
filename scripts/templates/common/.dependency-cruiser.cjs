// Layers import downward only: app/pages → widgets → features → entities → shared (agent-kit architecture/core).
// Imports inside .astro files are not parsed by dependency-cruiser; keep logic in .ts files.
const upward = (layer, above) => ({
  name: `no-upward-${layer}`,
  severity: 'error',
  comment: `${layer} must not import ${above.join(', ')}`,
  from: { path: `^src/${layer}/` },
  to: { path: `^src/(${above.join('|')})/` },
});

module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    upward('shared', ['entities', 'features', 'widgets', 'pages', 'app', 'layouts']),
    upward('entities', ['features', 'widgets', 'pages', 'app', 'layouts']),
    upward('features', ['widgets', 'pages', 'app', 'layouts']),
    upward('widgets', ['pages', 'app', 'layouts']),
    {
      name: 'no-cross-slice',
      severity: 'error',
      comment: 'slices of one layer do not import each other; move shared code down a layer',
      from: { path: '^src/(entities|features|widgets)/([^/]+)/' },
      to: { path: '^src/$1/', pathNot: '^src/$1/$2/' },
    },
    {
      name: 'no-deep-imports',
      severity: 'error',
      comment: 'import a slice through its index.ts',
      from: { pathNot: '^src/(entities|features|widgets)/' },
      to: { path: '^src/(entities|features|widgets)/[^/]+/.+', pathNot: '^src/(entities|features|widgets)/[^/]+/index\\.(ts|tsx)$' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(dist|\\.astro|\\.next|node_modules|\\.logs)/' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: { extensions: ['.ts', '.tsx', '.js', '.mjs', '.astro'] },
  },
};
