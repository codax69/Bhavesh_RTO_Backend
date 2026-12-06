module.exports = {
  apps: [
    {
      name: 'rto-api',
      script: './dist/server.js',
      exec_mode: 'fork',
      // Single instance avoids duplicate in-process node-cron jobs and split rate-limit state.
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      kill_timeout: 10000,
      env_production: {
        NODE_ENV: 'production',
      },
    },
  ],
};
