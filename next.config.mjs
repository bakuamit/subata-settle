export default {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: [
      { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Content-Type-Options", value: "nosniff" },
    ] }];
  },
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: "subata-settle.vercel.app" }],
        destination: "https://settle.amitpassi.com/:path*",
        permanent: true,
      },
      { source: "/labs/billing", destination: "/", permanent: false },
    ];
  },
};
