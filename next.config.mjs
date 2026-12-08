export default {
  poweredByHeader:false,
  skipTrailingSlashRedirect:true,
  distDir:process.env.NOCODE_BUILD_DIR||'.next',
  serverExternalPackages:['better-sqlite3','playwright','playwright-core'],
  // Preserve the existing 512 MB backup limit plus multipart headers. Individual
  // endpoints still enforce their smaller upload/JSON limits before saving.
  // Disable persistent dev caching after repeated Windows HMR reloads in regression tests.
  // Production builds retain webpack.
  experimental:{proxyClientMaxBodySize:'513mb',turbopackFileSystemCacheForDev:false},
  async headers(){
    return [
      {
        source:'/:path*',
        headers:[
          {key:'X-Content-Type-Options',value:'nosniff'},
          {key:'Referrer-Policy',value:'strict-origin-when-cross-origin'},
          {key:'X-Frame-Options',value:'SAMEORIGIN'},
          {key:'Permissions-Policy',value:'camera=(self), geolocation=(self), microphone=()'},
        ],
      },
    ];
  },
};
