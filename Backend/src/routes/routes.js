const express = require('express');
const router = express.Router();
const passport = require('passport');
const FacebookController = require('../controllers/FacebookController');

// 1. Login Facebook
router.get('/auth/facebook', passport.authenticate('facebook', { scope: ['email', 'user_posts'] }));

// 2. Callback
router.get('/auth/facebook/callback',
  passport.authenticate('facebook', { failureRedirect: '/' }),
  (req, res) => {
      //Login xong chuyển sang dashboard
      res.redirect('http://127.0.0.1:5500/Frontend/dashboard.html');
  }
);

// 3. API dữ liệu
router.get('/facebook/recent', FacebookController.getRecentPosts);
router.post('/facebook/analyze', FacebookController.analyzeSpecificPost);

module.exports = router;