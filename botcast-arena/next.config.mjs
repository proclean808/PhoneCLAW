/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  env: {
    BOTCAST_BUILD_CONTRACT_VERSION: '1.0.0',
  },
};

export default nextConfig;
