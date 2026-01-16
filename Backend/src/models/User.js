const mongoose = require('mongoose');

const UserSchema = new mongoose.Schema({
    facebookId: { type: String, required: true, unique: true },
    name: String,
    avatar: String,
    accessToken: String, 
    createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('User', UserSchema);