const express = require('express');
const session = require('express-session');
const passport = require('passport');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const app = express();

app.use(cors({
    origin: true, // Cho phép tất cả Fe
    credentials: true // Cho phép gửi Cookie/Session qua lại
}));

// 1. Cấu hình Middleware
app.use(cors());
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// 2. Cấu hình Session 
app.use(session({
    secret: process.env.SESSION_SECRET || 'secret_key',
    resave: false,
    saveUninitialized: true
}));

// 3. Khởi tạo Passport
app.use(passport.initialize());
app.use(passport.session());

// 4. Routes
app.use('/api', require('./src/routes/routes'));

// 5. Chạy Server
const PORT = process.env.PORT || 8000;
app.listen(PORT, () => {
    console.log(`🚀 Server Facebook chạy tại: http://localhost:${PORT}`);
});