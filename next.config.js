const fs = require('fs')
const path = require('path')

// While @falkordb/canvas is linked to a local checkout (`npm install ../falkordb-ui/web-components/canvas`),
// Turbopack has to be rooted above both projects, or it will not resolve files outside this one.
// This Next.js has no narrower option for linked packages, so the root is the closest folder that
// contains both — no wider than it must be. Without a link, nothing changes.
const linkedCanvasRoot = (() => {
  try {
    const link = path.join(__dirname, 'node_modules/@falkordb/canvas')
    if (!fs.lstatSync(link).isSymbolicLink()) return undefined
    // Both sides resolved, or a symlinked parent (macOS /tmp -> /private/tmp)
    // would never match and the root would climb to /.
    let root = fs.realpathSync(__dirname)
    const target = fs.realpathSync(link)
    // A relative path is absolute when the two are on different Windows drives.
    const outside = () => {
      const rel = path.relative(root, target)
      // `..` only as a whole component: `..canvas` is a folder inside root.
      return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)
    }
    while (outside() && root !== path.parse(root).root) root = path.dirname(root)

    // Only the filesystem root holds both when the link is on another disk or
    // mount, and Turbopack would then watch the whole filesystem. Leave the root
    // unset and warn instead of failing: `next start` and webpack builds load
    // this config too but never use the Turbopack root.
    if (root === path.parse(root).root) {
      console.warn(
        'The linked @falkordb/canvas shares no parent folder with this project other than the filesystem root, '
          + 'so Turbopack will not resolve it. Put both checkouts side by side, or install @falkordb/canvas from npm.',
      )
      return undefined
    }
    return root
  } catch {
    return undefined
  }
})()

// COVERAGE=1 builds for the e2e coverage run: unminified, with source maps for
// the client and the server, so V8 coverage maps back to the original sources.
// Never set it for a build that is shipped: the client maps are public.
const coverage = process.env.COVERAGE === '1'

/** @type {import('next').NextConfig} */

const nextConfig = {
  productionBrowserSourceMaps: coverage,
  allowedDevOrigins: ['127.0.0.1', '0.0.0.0'],
  output: 'standalone',
  reactStrictMode: true,
  // Keep falkordb server-only to avoid bundling BigInt in client/runtime
  // Share Redis error classes with the external driver for status classification.
  // Keep text-to-cypher external to avoid bundling native .node binaries
  serverExternalPackages: ['falkordb', '@redis/client', '@falkordb/text-to-cypher'],
  images: {
    unoptimized: true
  },
  experimental: {
    // Above the largest limit in lib/requestBodyLimit.ts, so proxy.ts sees that a body is too
    // large. Next.js cuts it here without an error.
    proxyClientMaxBodySize: '11mb',
  },
  // Enable Turbopack with SVG handling
  turbopack: {
    ...(linkedCanvasRoot && { root: linkedCanvasRoot }),
    rules: {
      // Convert SVG imports to React components using @svgr/webpack
      // This preserves the behavior from the webpack config below
      // 
      // Usage:
      //   import Logo from './logo.svg'           → React component
      //   import logoUrl from './logo.svg?url'    → string URL (Next.js built-in handling)
      // 
      // Note: Turbopack uses Next.js built-in asset handling for ?url query params,
      // so *.svg?url imports will return the file URL instead of a React component
      '*.svg': {
        loaders: ['@svgr/webpack'],
        as: '*.js',
      },
    },
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload'
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY'
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff'
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin'
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()'
          }
        ]
      }
    ];
  },
  // Webpack config for production builds (next build --webpack)
  // SVG handling + local @falkordb/canvas alias
  webpack(config, { dev }) {
    if (coverage && !dev) {
      config.devtool = 'source-map'
      config.optimization.minimize = false
    }

    // Grab the existing rule that handles SVG imports
    const fileLoaderRule = config.module.rules.find((rule) =>
      rule.test?.test?.('.svg'),
    )

    config.module.rules.push(
      // Reapply the existing rule, but only for svg imports ending in ?url
      {
        ...fileLoaderRule,
        test: /\.svg$/i,
        resourceQuery: /url/, // *.svg?url
      },
      // Convert all other *.svg imports to React components
      {
        test: /\.svg$/i,
        issuer: fileLoaderRule.issuer,
        resourceQuery: { not: [...fileLoaderRule.resourceQuery.not, /url/] }, // exclude if *.svg?url
        use: ['@svgr/webpack'],
      },
    )

    // Modify the file loader rule to ignore *.svg, since we have it handled now.
    fileLoaderRule.exclude = /\.svg$/i

    return config
  },
}

module.exports = nextConfig
