import type { NextConfig } from "next"

const config: NextConfig = {
  agentRules: false,
  reactStrictMode: true,
  async rewrites() {
    return [{ source: "/demo", destination: "/demo/index.html" }]
  },
  async headers() {
    return [
      {
        source: "/demo/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      },
    ]
  },
}

export default config
