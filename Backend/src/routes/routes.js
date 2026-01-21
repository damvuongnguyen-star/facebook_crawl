const express = require('express');
const router = express.Router();

// Import Controller
const FacebookController = require('../controllers/FacebookController');
const pricontroller = require('../controllers/Youtube_PrivateController');
const publiccontroller = require('../controllers/Youtube_PublicController');
const passport = require('passport');

// --- FACEBOOK  ---
router.get('/auth/facebook', passport.authenticate('facebook', { scope: ['email', 'user_posts'] }));
router.get('/auth/facebook/callback', passport.authenticate('facebook', { failureRedirect: '/' }), (req, res) => res.redirect('http://localhost:3000/fb_dashboard.html'));
router.get('/facebook/recent', FacebookController.getRecentPosts);
router.post('/facebook/analyze', FacebookController.analyzeSpecificPost);
router.get('/facebook/history', FacebookController.getScanHistory);

// --- YOUTUBE ---

// Public 
router.post('/youtube/scan', publiccontroller.getDataByUrl); 

// Private
router.get('/youtube/auth', pricontroller.loginGoogle);
router.get('/auth/google/callback', pricontroller.GoogleCallBack);
//Hiển thi vid
router.get('/youtube/videos', publiccontroller.getVideos)
module.exports = router;