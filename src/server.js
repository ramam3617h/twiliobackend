// server.js
const express = require('express');
const twilio = require('twilio');
const cors = require('cors');
const mongoose = require('mongoose');
require('dotenv').config();

const app = express();

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// MongoDB Models
const tenantSchema = new mongoose.Schema({
  name: { type: String, required: true },
  phoneNumber: { type: String, required: true },
  twilioAccountSid: { type: String, required: true },
  twilioAuthToken: { type: String, required: true },
  twilioPhoneNumbers: [String],
  createdAt: { type: Date, default: Date.now }
});

const callSchema = new mongoose.Schema({
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant' },
  callSid: String,
  from: String,
  to: String,
  status: String,
  duration: Number,
  recordingUrl: String,
  recordingSid: String,
  createdAt: { type: Date, default: Date.now }
});

const smsSchema = new mongoose.Schema({
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant' },
  messageSid: String,
  from: String,
  to: String,
  body: String,
  direction: { type: String, enum: ['inbound', 'outbound'] },
  status: String,
  createdAt: { type: Date, default: Date.now }
});

const conferenceSchema = new mongoose.Schema({
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant' },
  conferenceSid: String,
  friendlyName: String,
  status: String,
  participants: [{
    callSid: String,
    phoneNumber: String,
    status: String
  }],
  recordingUrl: String,
  recordingSid: String,
  createdAt: { type: Date, default: Date.now }
});

const recordingSchema = new mongoose.Schema({
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant' },
  recordingSid: String,
  callSid: String,
  conferenceSid: String,
  duration: Number,
  url: String,
  channels: Number,
  createdAt: { type: Date, default: Date.now }
});

const Tenant = mongoose.model('Tenant', tenantSchema);
const Call = mongoose.model('Call', callSchema);
const SMS = mongoose.model('SMS', smsSchema);
const Conference = mongoose.model('Conference', conferenceSchema);
const Recording = mongoose.model('Recording', recordingSchema);

// Connect to MongoDB
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/twilio-multitenant', {
  useNewUrlParser: true,
  useUnifiedTopology: true
}).then(() => console.log('MongoDB connected'))
  .catch(err => console.error('MongoDB connection error:', err));

// Initialize Twilio client for each tenant
const getTwilioClient = (tenant) => {
  return twilio(tenant.twilioAccountSid, tenant.twilioAuthToken);
};

// ==================== TENANT ROUTES ====================

// Get all tenants
app.get('/api/tenants', async (req, res) => {
  try {
    const tenants = await Tenant.find().select('-twilioAuthToken');
    res.json(tenants);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Create a new tenant
app.post('/api/tenants', async (req, res) => {
  try {
    const { name, phoneNumber, twilioAccountSid, twilioAuthToken } = req.body;
    
    const tenant = new Tenant({
      name,
      phoneNumber,
      twilioAccountSid,
      twilioAuthToken,
      twilioPhoneNumbers: [phoneNumber]
    });
    
    await tenant.save();
    
    const tenantResponse = tenant.toObject();
    delete tenantResponse.twilioAuthToken;
    
    res.status(201).json(tenantResponse);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== CALL ROUTES ====================

// Make a call with optional recording
app.post('/api/tenants/:tenantId/calls', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const { to, from, record = false } = req.body;
    
    const tenant = await Tenant.findById(tenantId);
    if (!tenant) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    
    const client = getTwilioClient(tenant);
    
    const callParams = {
      url: `${process.env.BASE_URL}/api/twiml/voice`,
      to: to,
      from: from || tenant.phoneNumber,
      statusCallback: `${process.env.BASE_URL}/api/tenants/${tenantId}/calls/status`,
      statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed']
    };
    
    // Enable recording if requested
    if (record) {
      callParams.record = true;
      callParams.recordingStatusCallback = `${process.env.BASE_URL}/api/tenants/${tenantId}/recordings/status`;
      callParams.recordingStatusCallbackEvent = ['completed'];
    }
    
    const call = await client.calls.create(callParams);
    
    // Save call to database
    const callRecord = new Call({
      tenantId: tenant._id,
      callSid: call.sid,
      from: from || tenant.phoneNumber,
      to: to,
      status: call.status
    });
    
    await callRecord.save();
    
    res.json({
      success: true,
      callSid: call.sid,
      status: call.status,
      recording: record
    });
  } catch (error) {
    console.error('Call error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get call history for a tenant
app.get('/api/tenants/:tenantId/calls', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const calls = await Call.find({ tenantId })
      .sort({ createdAt: -1 })
      .limit(50);
    res.json(calls);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Call status callback
app.post('/api/tenants/:tenantId/calls/status', async (req, res) => {
  try {
    const { CallSid, CallStatus, CallDuration } = req.body;
    
    await Call.findOneAndUpdate(
      { callSid: CallSid },
      { 
        status: CallStatus,
        duration: CallDuration ? parseInt(CallDuration) : null
      }
    );
    
    res.sendStatus(200);
  } catch (error) {
    console.error('Status callback error:', error);
    res.sendStatus(500);
  }
});

// ==================== SMS ROUTES ====================

// Send SMS
app.post('/api/tenants/:tenantId/sms', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const { to, body, from } = req.body;
    
    const tenant = await Tenant.findById(tenantId);
    if (!tenant) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    
    const client = getTwilioClient(tenant);
    
    const message = await client.messages.create({
      body: body,
      to: to,
      from: from || tenant.phoneNumber,
      statusCallback: `${process.env.BASE_URL}/api/tenants/${tenantId}/sms/status`
    });
    
    // Save SMS to database
    const smsRecord = new SMS({
      tenantId: tenant._id,
      messageSid: message.sid,
      from: from || tenant.phoneNumber,
      to: to,
      body: body,
      direction: 'outbound',
      status: message.status
    });
    
    await smsRecord.save();
    
    res.json({
      success: true,
      messageSid: message.sid,
      status: message.status
    });
  } catch (error) {
    console.error('SMS error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get SMS history
app.get('/api/tenants/:tenantId/sms', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const messages = await SMS.find({ tenantId })
      .sort({ createdAt: -1 })
      .limit(50);
    res.json(messages);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// SMS status callback
app.post('/api/tenants/:tenantId/sms/status', async (req, res) => {
  try {
    const { MessageSid, MessageStatus } = req.body;
    
    await SMS.findOneAndUpdate(
      { messageSid: MessageSid },
      { status: MessageStatus }
    );
    
    res.sendStatus(200);
  } catch (error) {
    console.error('SMS status callback error:', error);
    res.sendStatus(500);
  }
});

// Incoming SMS webhook
app.post('/api/tenants/:tenantId/sms/incoming', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const { From, To, Body, MessageSid } = req.body;
    
    // Save incoming SMS
    const smsRecord = new SMS({
      tenantId,
      messageSid: MessageSid,
      from: From,
      to: To,
      body: Body,
      direction: 'inbound',
      status: 'received'
    });
    
    await smsRecord.save();
    
    // Optional: Auto-reply with TwiML
    const twiml = new twilio.twiml.MessagingResponse();
    twiml.message('Thank you for your message. We will get back to you soon.');
    
    res.type('text/xml');
    res.send(twiml.toString());
  } catch (error) {
    console.error('Incoming SMS error:', error);
    res.sendStatus(500);
  }
});

// ==================== CONFERENCE ROUTES ====================

// Create a conference call
app.post('/api/tenants/:tenantId/conferences', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const { friendlyName, participants, record = false } = req.body;
    
    const tenant = await Tenant.findById(tenantId);
    if (!tenant) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    
    const client = getTwilioClient(tenant);
    
    // Create conference room identifier
    const conferenceName = friendlyName || `Conference-${Date.now()}`;
    
    // Save conference to database
    const conferenceRecord = new Conference({
      tenantId: tenant._id,
      friendlyName: conferenceName,
      status: 'in-progress',
      participants: []
    });
    
    await conferenceRecord.save();
    
    // Call each participant and add them to the conference
    const callPromises = participants.map(async (participantNumber) => {
      try {
        const callParams = {
          url: `${process.env.BASE_URL}/api/twiml/conference/${conferenceRecord._id}?record=${record}`,
          to: participantNumber,
          from: tenant.phoneNumber,
          statusCallback: `${process.env.BASE_URL}/api/tenants/${tenantId}/conferences/${conferenceRecord._id}/status`,
          statusCallbackEvent: ['answered', 'completed']
        };
        
        const call = await client.calls.create(callParams);
        
        // Add participant to conference record
        conferenceRecord.participants.push({
          callSid: call.sid,
          phoneNumber: participantNumber,
          status: call.status
        });
        
        return call;
      } catch (error) {
        console.error(`Error calling ${participantNumber}:`, error);
        return null;
      }
    });
    
    await Promise.all(callPromises);
    await conferenceRecord.save();
    
    res.json({
      success: true,
      conferenceSid: conferenceRecord._id,
      conferenceName: conferenceName,
      participantCount: conferenceRecord.participants.length
    });
  } catch (error) {
    console.error('Conference error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get conference list
app.get('/api/tenants/:tenantId/conferences', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const conferences = await Conference.find({ tenantId })
      .sort({ createdAt: -1 })
      .limit(50);
    res.json(conferences);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Conference status callback
app.post('/api/tenants/:tenantId/conferences/:conferenceId/status', async (req, res) => {
  try {
    const { conferenceId } = req.params;
    const { CallSid, CallStatus } = req.body;
    
    const conference = await Conference.findById(conferenceId);
    if (conference) {
      const participant = conference.participants.find(p => p.callSid === CallSid);
      if (participant) {
        participant.status = CallStatus;
        await conference.save();
      }
    }
    
    res.sendStatus(200);
  } catch (error) {
    console.error('Conference status callback error:', error);
    res.sendStatus(500);
  }
});

// ==================== RECORDING ROUTES ====================

// Get recordings for a tenant
app.get('/api/tenants/:tenantId/recordings', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const recordings = await Recording.find({ tenantId })
      .sort({ createdAt: -1 })
      .limit(50);
    res.json(recordings);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Recording status callback
app.post('/api/tenants/:tenantId/recordings/status', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const { RecordingSid, CallSid, RecordingUrl, RecordingDuration, RecordingChannels } = req.body;
    
    // Update call record with recording URL
    await Call.findOneAndUpdate(
      { callSid: CallSid },
      { 
        recordingUrl: RecordingUrl,
        recordingSid: RecordingSid
      }
    );
    
    // Save recording to database
    const recordingRecord = new Recording({
      tenantId: tenantId,
      recordingSid: RecordingSid,
      callSid: CallSid,
      duration: parseInt(RecordingDuration) || 0,
      url: RecordingUrl,
      channels: RecordingChannels || 1
    });
    
    await recordingRecord.save();
    
    res.sendStatus(200);
  } catch (error) {
    console.error('Recording callback error:', error);
    res.sendStatus(500);
  }
});

// Download recording
app.get('/api/tenants/:tenantId/recordings/:recordingSid/download', async (req, res) => {
  try {
    const { tenantId, recordingSid } = req.params;
    
    const tenant = await Tenant.findById(tenantId);
    if (!tenant) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    
    const recording = await Recording.findOne({ recordingSid });
    if (!recording) {
      return res.status(404).json({ error: 'Recording not found' });
    }
    
    const client = getTwilioClient(tenant);
    const recordingInstance = await client.recordings(recordingSid).fetch();
    
    res.json({
      url: `https://api.twilio.com${recordingInstance.uri.replace('.json', '.mp3')}`,
      duration: recordingInstance.duration
    });
  } catch (error) {
    console.error('Recording download error:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== TWIML ROUTES ====================

// TwiML for voice calls
app.post('/api/twiml/voice', (req, res) => {
  const twiml = new twilio.twiml.VoiceResponse();
  
  twiml.say({ voice: 'alice' }, 'Hello! This is a call from your application.');
  
  // You can add more complex call flows here
  
  res.type('text/xml');
  res.send(twiml.toString());
});

// TwiML for conference calls
app.post('/api/twiml/conference/:conferenceId', async (req, res) => {
  try {
    const { conferenceId } = req.params;
    const { record } = req.query;
    
    const conference = await Conference.findById(conferenceId);
    if (!conference) {
      return res.status(404).send('Conference not found');
    }
    
    const twiml = new twilio.twiml.VoiceResponse();
    
    const dial = twiml.dial();
    const conferenceOptions = {
      startConferenceOnEnter: true,
      endConferenceOnExit: false,
      statusCallback: `${process.env.BASE_URL}/api/conferences/${conferenceId}/events`,
      statusCallbackEvent: ['start', 'end', 'join', 'leave']
    };
    
    // Enable recording if requested
    if (record === 'true') {
      conferenceOptions.record = 'record-from-start';
      conferenceOptions.recordingStatusCallback = `${process.env.BASE_URL}/api/conferences/${conferenceId}/recording-status`;
    }
    
    dial.conference(conferenceOptions, conference.friendlyName);
    
    res.type('text/xml');
    res.send(twiml.toString());
  } catch (error) {
    console.error('Conference TwiML error:', error);
    res.sendStatus(500);
  }
});

// Conference events callback
app.post('/api/conferences/:conferenceId/events', async (req, res) => {
  try {
    const { conferenceId } = req.params;
    const { StatusCallbackEvent, ConferenceSid } = req.body;
    
    const conference = await Conference.findById(conferenceId);
    if (conference) {
      if (StatusCallbackEvent === 'conference-start') {
        conference.conferenceSid = ConferenceSid;
        conference.status = 'in-progress';
      } else if (StatusCallbackEvent === 'conference-end') {
        conference.status = 'completed';
      }
      await conference.save();
    }
    
    res.sendStatus(200);
  } catch (error) {
    console.error('Conference event callback error:', error);
    res.sendStatus(500);
  }
});

// Conference recording callback
app.post('/api/conferences/:conferenceId/recording-status', async (req, res) => {
  try {
    const { conferenceId } = req.params;
    const { RecordingSid, RecordingUrl, RecordingDuration } = req.body;
    
    const conference = await Conference.findById(conferenceId);
    if (conference) {
      conference.recordingUrl = RecordingUrl;
      conference.recordingSid = RecordingSid;
      await conference.save();
      
      // Save to recordings collection
      const recordingRecord = new Recording({
        tenantId: conference.tenantId,
        recordingSid: RecordingSid,
        conferenceSid: conference.conferenceSid,
        duration: parseInt(RecordingDuration) || 0,
        url: RecordingUrl,
        channels: 1
      });
      
      await recordingRecord.save();
    }
    
    res.sendStatus(200);
  } catch (error) {
    console.error('Conference recording callback error:', error);
    res.sendStatus(500);
  }
});

// Incoming call webhook
app.post('/api/tenants/:tenantId/incoming', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const { From, To, CallSid } = req.body;
    
    // Save incoming call
    const callRecord = new Call({
      tenantId,
      callSid: CallSid,
      from: From,
      to: To,
      status: 'in-progress'
    });
    
    await callRecord.save();
    
    const twiml = new twilio.twiml.VoiceResponse();
    twiml.say({ voice: 'alice' }, 'Thank you for calling. Please hold while we connect you.');
    
    // Forward to a number or create custom flow
    // twiml.dial('+1234567890');
    
    res.type('text/xml');
    res.send(twiml.toString());
  } catch (error) {
    console.error('Incoming call error:', error);
    res.sendStatus(500);
  }
});

// ==================== PHONE NUMBER ROUTES ====================

// Get available phone numbers
app.get('/api/tenants/:tenantId/available-numbers', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const { areaCode, country = 'US' } = req.query;
    
    const tenant = await Tenant.findById(tenantId);
    if (!tenant) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    
    const client = getTwilioClient(tenant);
    
    const numbers = await client.availablePhoneNumbers(country)
      .local
      .list({ areaCode, limit: 20 });
    
    res.json(numbers.map(n => ({
      phoneNumber: n.phoneNumber,
      friendlyName: n.friendlyName,
      locality: n.locality,
      region: n.region
    })));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Purchase a phone number
app.post('/api/tenants/:tenantId/numbers', async (req, res) => {
  try {
    const { tenantId } = req.params;
    const { phoneNumber } = req.body;
    
    const tenant = await Tenant.findById(tenantId);
    if (!tenant) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    
    const client = getTwilioClient(tenant);
    
    const purchasedNumber = await client.incomingPhoneNumbers.create({
      phoneNumber: phoneNumber,
      voiceUrl: `${process.env.BASE_URL}/api/tenants/${tenantId}/incoming`,
      smsUrl: `${process.env.BASE_URL}/api/tenants/${tenantId}/sms/incoming`
    });
    
    tenant.twilioPhoneNumbers.push(phoneNumber);
    await tenant.save();
    
    res.json({
      success: true,
      phoneNumber: purchasedNumber.phoneNumber,
      sid: purchasedNumber.sid
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Make sure BASE_URL is set to your public URL for webhooks`);
});

module.exports = app;
