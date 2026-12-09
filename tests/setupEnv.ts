process.env.NODE_ENV ||= 'test';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/rto-unit-test';
process.env.SECRET_KEY ||= 'unit-test-secret-key-at-least-16-chars';
process.env.SESSION_SECRET ||= 'unit-test-session-secret-at-least-16-chars';
