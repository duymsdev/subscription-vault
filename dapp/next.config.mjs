/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  webpack: (config) => {
    // MeshJS (cardano-sdk/libsodium) cần WebAssembly
    config.experiments = { ...config.experiments, asyncWebAssembly: true, layers: true, topLevelAwait: true };
    return config;
  },
};
export default nextConfig;
