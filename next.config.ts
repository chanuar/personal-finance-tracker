import type { NextConfig } from 'next';

const config: NextConfig = {
  serverExternalPackages: ['pdfjs-dist'],
  devIndicators: false,
  poweredByHeader: false,
  logging: { incomingRequests: false },
};

export default config;
