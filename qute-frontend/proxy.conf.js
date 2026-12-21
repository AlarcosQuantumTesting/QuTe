module.exports = {
  "/qsauronback": {
    target: "https://alarcosj.esi.uclm.es",
    secure: true,
    changeOrigin: true,
    onProxyRes: function (proxyRes) {
      const cookies = proxyRes.headers['set-cookie'];
      if (cookies) {
        proxyRes.headers['set-cookie'] = cookies.map(cookie =>
          cookie
            .replace(/;\s*Secure/gi, '')
            .replace(/;\s*SameSite=None/gi, '; SameSite=Lax')
        );
      }
    }
  }
};
