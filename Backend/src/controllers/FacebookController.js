const passport = require ('passport');
const FacebookStrategy = require ('passport-facebook').Strategy;
const axios = require ('axios');
const User = require('../models/User');
const Post = require('../models/Post');


//Cấu hình passport
//Copy trên google
passport.use(new FacebookStrategy({
    clientID: process.env.FACEBOOK_APP_ID,
    clientSecret: process.env.FACEBOOK_APP_SECRET,
    callbackURL: process.env.FACEBOOK_REDIRECT_URI,
    profileFields: ['id', 'displayName', 'photos', 'email']
  },
  async function(accessToken, refreshToken, profile, cb) {
    try {
        //Lưu user vào db 
        const user = await User.findOneAndUpdate(
            { facebookId: profile.id },
            { 
                name: profile.displayName,
                avatar: profile.photos[0]?.value,
                accessToken: accessToken // Cập nhật token
            },
            { upsert: true, new: true }
        );
        return cb(null, user);
    } catch (err) {
        return cb(err, null);
    }
  }
));

// Lưu ID vào Session
passport.serializeUser((user, cb) => {
    cb(null, user.id); // Chỉ lưu _id của MongoDB vào session 
});

// Lấy thông tin User từ Session (kèm Token từ DB)
passport.deserializeUser(async (id, cb) => {
    try {
        const user = await User.findById(id); // Mỗi lần gọi API sẽ vào DB lấy Token ra
        cb(null, user);
    } catch (err) {
        cb(err, null);
    }
});
// Các hàm gọi API 
// Sử dụng token lưu từ db
// tham khảo AI
exports.getRecentPosts = async (req, res) => {
    // Token nằm trong req.user (do deserializeUser lấy từ DB ra)
    if (!req.user || !req.user.accessToken) {
        return res.status(401).json({ msg: "Vui lòng đăng nhập lại!" });
    }

    try {
        const token = req.user.accessToken; // Lấy token từ DB
        const url = `https://graph.facebook.com/me/feed?fields=id,message,created_time,full_picture,likes.summary(true),comments.summary(true),shares&limit=5&access_token=${token}`;
        
        const response = await axios.get(url);
        res.json(response.data);
    } catch (error) {
        res.status(500).json({ error: error.response?.data || "Lỗi lấy dữ liệu" });
    }
};

//Hàm ngắt 
//Facebook chặn do nghi ngờ spambot
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
// Hàm crawl comment
//Tham khảo google và AI
exports.analyzeSpecificPost = async (req, res) => {
    //1. Check user và lấy token 
    const { url } = req.body;
    if (!req.user || !req.user.accessToken) {
        return res.status(401).json({ msg: "Vui lòng đăng nhập lại!" });
    }

    // 1.1 Hàm tách ID 
    const extractId = (link) => {
        const match = link.match(/(?:posts\/|fbid=|comments\/|story_fbid=)([0-9]+)/);
        return match ? match[1] : null;
    };
    // 1.2 Hàm check ID
    const postId = extractId(url);
    if (!postId) return res.status(400).json({ msg: "Link không hợp lệ!" });

    try {
        // 2. Lấy thông tin cơ bản của bài viết trước 
        // Tạo bản ghi trong db sau đó mới lấy comment xuống
        const token = req.user.accessToken; // Lấy token từ DB
        const postInfoUrl = `https://graph.facebook.com/${postId}?fields=id,message,full_picture,shares,likes.summary(true),comments.summary(true)&access_token=${token}`;
        const postRes = await axios.get(postInfoUrl);
        const postData = postRes.data;

        // 3. Tạo bản ghi ban đầu trong DB
        let currentPost = await Post.create({
            userId: req.user._id,
            facebookPostId: postData.id,
            content: postData.message || "",
            image: postData.full_picture,
            stats: {
                likes: postData.likes?.summary?.total_count || 0,
                comments: 0, 
                shares: postData.shares?.count || 0
            },
            commentsDetail: [] 
        });

        //4. Bắt đầu quét
        
        let nextPageUrl = `https://graph.facebook.com/${postId}/comments?fields=id,message,from,created_time&limit=100&access_token=${token}`;
        let totalScanned = 0;
        let loopCount = 0;

        console.log(" Bắt đầu quét comment...");

        while (nextPageUrl) {
            const response = await axios.get(nextPageUrl);
            const data = response.data;
            const commentsBatch = data.data || [];

            if (commentsBatch.length > 0) {
                // Chuẩn hóa data
                const formattedBatch = commentsBatch.map(c => ({
                    commentId: c.id,
                    authorName: c.from?.name || "Ẩn danh",
                    authorId: c.from?.id,
                    message: c.message || "",
                    created_time: c.created_time
                }));

                // Update vào DB luôn
                // Tránh tràn ram
                await Post.findByIdAndUpdate(currentPost._id, {
                    $push: { commentsDetail: { $each: formattedBatch } },
                    $inc: { "stats.comments": formattedBatch.length }
                });

                totalScanned += formattedBatch.length;
                process.stdout.write(`\r✅ Đã lấy được: ${totalScanned} cmt...`); 
            }

            // Lấy trang tiếp theo
            nextPageUrl = data.paging?.next;
            
            // Chống spam
            loopCount++;
            if (loopCount % 50 === 0) await sleep(5000); // Ngắt sau mỗi 5000 cmt
            else await sleep(500); 
        }

        console.log("\n🏁 Hoàn tất quét!");

        // 5. Lấy bản ghi hoàn chỉnh cuối cùng từ DB ra
        const finalResult = await Post.findById(currentPost._id);

        // Trả về json
        res.json({
            msg: "Quét hoàn tất!",
            total_scanned: totalScanned,
            data: finalResult // Chứa toàn bộ nội dung + full list comment
        });

    } catch (error) {
        console.error("❌ Lỗi:", error.message);
        res.status(500).json({ error: "Lỗi trong quá trình quét: " + error.message });
    }
};