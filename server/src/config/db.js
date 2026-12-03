const dns = require('dns');
const mongoose = require('mongoose');

/**
 * Ensure SRV DNS resolution works for mongodb+srv:// URIs on Windows/networks
 * where Node's c-ares default DNS server refuses SRV queries (ECONNREFUSED).
 */
const ensureSrvDnsResolution = async (mongoURI) => {
  if (!mongoURI || !mongoURI.startsWith('mongodb+srv://')) return;

  try {
    const afterProto = mongoURI.slice('mongodb+srv://'.length);
    const atIdx = afterProto.lastIndexOf('@');
    const hostPart = (atIdx >= 0 ? afterProto.slice(atIdx + 1) : afterProto).split('/')[0].split('?')[0];
    if (!hostPart) return;

    await dns.promises.resolveSrv(`_mongodb._tcp.${hostPart}`);
  } catch (err) {
    if (err && (err.code === 'ECONNREFUSED' || err.code === 'ETIMEOUT' || err.code === 'ESERVFAIL')) {
      dns.setServers(['8.8.8.8', '1.1.1.1']);
    }
  }
};

/**
 * Connect to MongoDB safely with error handling and retry guidance.
 */
const connectDB = async () => {
  try {
    const mongoURI = process.env.MONGODB_URI;

    if (!mongoURI) {
      console.warn('⚠️  WARNING: MONGODB_URI is not defined in environment variables.');
      console.warn('   Please set MONGODB_URI in server/.env (e.g. MongoDB Atlas connection string).');
      return null;
    }

    await ensureSrvDnsResolution(mongoURI);

    // Connect with Mongoose (5 second timeout so app remains responsive if DB is offline)
    const conn = await mongoose.connect(mongoURI, {
      autoIndex: true, // Build indexes automatically in development
      serverSelectionTimeoutMS: 5000,
    });

    console.log(`✅ MongoDB Connected successfully: ${conn.connection.host}`);
    console.log(`📦 Database Name: ${conn.connection.name}`);
    return conn;
  } catch (error) {
    console.error(`❌ MongoDB Connection Error: ${error.message}`);
    console.warn('💡 Tip: Ensure your MongoDB Atlas cluster is active and your current IP is whitelisted (0.0.0.0/0).');
    
    // In production, database connection is mandatory
    if (process.env.NODE_ENV === 'production') {
      console.error('Critical failure: Server cannot function without database connection. Exiting...');
      process.exit(1);
    }
    // In development, return null so API server can continue running without hard crashing
    return null;
  }
};

module.exports = connectDB;
