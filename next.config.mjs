/** @type {import('next').NextConfig} */
const nextConfig = {
  // Static export: `next build` writes a plain static site to ./out,
  // which Netlify serves directly (no server functions needed).
  output: "export",
  images: { unoptimized: true },
};

export default nextConfig;
