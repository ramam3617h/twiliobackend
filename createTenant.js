const mongoose = require('mongoose');
const readline = require('readline');
require('dotenv').config();

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

const tenantSchema = new mongoose.Schema({
  name: { type: String, required: true },
  phoneNumber: { type: String, required: true },
  twilioAccountSid: { type: String, required: true },
  twilioAuthToken: { type: String, required: true },
  twilioPhoneNumbers: [String],
  createdAt: { type: Date, default: Date.now }
});

const Tenant = mongoose.model('Tenant', tenantSchema);

const question = (query) => new Promise((resolve) => rl.question(query, resolve));

async function createTenant() {
  try {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('Connected to MongoDB\n');

    const name = await question('Tenant Name: ');
    const phoneNumber = await question('Phone Number (E.164 format, e.g., +1234567890): ');
    const twilioAccountSid = await question('Twilio Account SID: ');
    const twilioAuthToken = await question('Twilio Auth Token: ');

    const tenant = new Tenant({
      name,
      phoneNumber,
      twilioAccountSid,
      twilioAuthToken,
      twilioPhoneNumbers: [phoneNumber]
    });

    await tenant.save();
    console.log('\n✅ Tenant created successfully!');
    console.log('Tenant ID:', tenant._id);

  } catch (error) {
    console.error('❌ Error:', error.message);
  } finally {
    rl.close();
    await mongoose.connection.close();
    process.exit(0);
  }
}

createTenant();
