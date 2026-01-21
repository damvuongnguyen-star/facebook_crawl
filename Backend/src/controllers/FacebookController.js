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
    try {
        const { url } = req.body;
        console.log("🔍 URL:", url);

        if (!req.user || !req.user.accessToken) return res.status(401).json({ msg: "Vui lòng đăng nhập lại!" });
        const token = req.user.accessToken;
        const API_VERSION = 'v21.0'; 

        // ==================================================================
        // BƯỚC 1: PHÂN LOẠI & TÌM ID
        // ==================================================================
        let targetId = null;
        let isConfirmedNumericId = false; // Cờ đánh dấu: Nếu là Fanpage thì bật lên

        // --- THỬ CÁCH 1: HỎI FACEBOOK ID CHUẨN (Dành cho Fanpage/Public) ---
        try {
            console.log("📡 Đang kiểm tra loại bài viết...");
            const resolveUrl = `https://graph.facebook.com/${API_VERSION}/?id=${encodeURIComponent(url)}&fields=id,og_object{id}&access_token=${token}`;
            const resolveRes = await axios.get(resolveUrl);
            const data = resolveRes.data;

            // Ưu tiên 1: Lấy ID từ og_object (Chuẩn nhất cho bài viết chia sẻ/link)
            if (data.og_object && data.og_object.id) {
                targetId = data.og_object.id;
                isConfirmedNumericId = true;
                console.log("✅ [Fanpage Logic] Tìm thấy ID SỐ trong og_object:", targetId);
            } 
            // Ưu tiên 2: Lấy ID trực tiếp (Nếu nó là số)
            else if (data.id && /^\d+$/.test(data.id)) {
                targetId = data.id;
                isConfirmedNumericId = true;
                console.log("✅ [Fanpage Logic] Tìm thấy ID SỐ trực tiếp:", targetId);
            }
        } catch (err) {
            console.log("⚠️ Không resolve được ID (Khả năng là Profile/Private). Chuyển sang Regex...");
        }

        // --- THỬ CÁCH 2: REGEX FALLBACK (Dành cho Profile/Private) ---
        // Chỉ chạy nếu Cách 1 thất bại
        if (!targetId) {
            const patterns = [
                /(?:pfbid)([a-zA-Z0-9]+)/,
                /\/posts\/([a-zA-Z0-9._-]+)/,
                /[?&]fbid=(\d+)/,
                /story_fbid=(\d+)/
            ];

            for (const regex of patterns) {
                const match = url.match(regex);
                if (match) {
                    if (url.includes('pfbid')) targetId = `pfbid${match[1]}`;
                    else targetId = match[1].replace('/', '');
                    break;
                }
            }
            console.log("✅ [Profile Logic] Dùng Regex trích xuất ID:", targetId);
        }

        if (!targetId) return res.status(400).json({ msg: "Không tìm thấy ID hợp lệ." });

        // ==================================================================
        // BƯỚC 2: GỌI API LẤY DATA (NESTED REQUEST)
        // ==================================================================
        
        const fields = [
            'id', 'message', 'full_picture', 
            'attachments',
            'reactions.summary(true)', 
            'shares',
            // Lấy comment luôn tại đây
            'comments.limit(100).filter(stream).summary(true){id,message,from,created_time}' 
        ].join(',');

        let infoUrl = `https://graph.facebook.com/${API_VERSION}/${targetId}?fields=${fields}&access_token=${token}`;
        
        let postData;
        try {
            const res = await axios.get(infoUrl);
            postData = res.data;
        } catch (err) {
            // 🔥 LOGIC BẢO VỆ: CHỈ GHÉP ID KHI CẦN THIẾT 🔥
            
            // Điều kiện để ghép UserID (Logic Profile):
            // 1. ID hiện tại KHÔNG PHẢI là số chuẩn (tức là đang dùng pfbid/text)
            // 2. Lỗi trả về là #12 (Invalid ID) hoặc #100
            // 3. Có UserID trong req
            if (!isConfirmedNumericId && (err.response?.data?.error?.code === 12 || err.response?.data?.error?.code === 100) && req.user.facebookId) {
                try {
                    console.log("⚠️ [Profile Logic] ID Text bị lỗi. Đang kích hoạt chế độ ghép UserID...");
                    const compositeId = `${req.user.facebookId}_${targetId}`;
                    infoUrl = `https://graph.facebook.com/${API_VERSION}/${compositeId}?fields=${fields}&access_token=${token}`;
                    const res2 = await axios.get(infoUrl);
                    postData = res2.data;
                    console.log("✅ [Profile Logic] Đã cứu thành công bằng ID Ghép!");
                } catch (e) { 
                    console.error("❌ Hết cách cứu:", e.response?.data?.error?.message);
                    return res.status(400).json({ msg: "Lỗi quyền truy cập.", detail: e.response?.data });
                }
            } else { 
                // Nếu là Fanpage (isConfirmedNumericId = true) mà lỗi -> Lỗi thật, không ghép bậy bạ.
                console.error("❌ Lỗi API (Fanpage/Other):", err.response?.data?.error?.message);
                return res.status(400).json({ msg: "Lỗi Facebook API", detail: err.response?.data });
            }
        }

        // ==================================================================
        // BƯỚC 3: XỬ LÝ DỮ LIỆU & LƯU DB
        // ==================================================================

        let commentsList = [];
        let nextCmtUrl = null;

        if (postData.comments) {
            commentsList = postData.comments.data || [];
            if (postData.comments.paging && postData.comments.paging.next) {
                nextCmtUrl = postData.comments.paging.next;
            }
        }
        
        console.log(`🔎 Kết quả: Tìm thấy ${commentsList.length} cmt ban đầu.`);

        // Chuẩn bị dữ liệu lưu
        let finalImage = postData.full_picture;
        let finalContent = postData.message;
        if (postData.attachments?.data?.[0]) {
            const att = postData.attachments.data[0];
            if (!finalImage) finalImage = att.media?.image?.src || att.target?.cover_image?.source;
            if (!finalContent) finalContent = att.title || att.description;
        }

        const stats = {
            likes: postData.reactions?.summary?.total_count || 0,
            comments: postData.comments?.summary?.total_count || 0,
            shares: postData.shares?.count || 0
        };

        const currentPost = await Post.findOneAndUpdate(
            { facebookPostId: postData.id, userId: req.user._id },
            { 
                userId: req.user._id,
                facebookPostId: postData.id,
                content: finalContent || "Không có nội dung",
                image: finalImage,
                stats: stats,
                commentsDetail: [] // Reset để nạp mới
            },
            { upsert: true, new: true }
        );

        // Lưu batch đầu tiên
        if (commentsList.length > 0) {
            const initialBatch = commentsList.map(c => ({
                commentId: c.id,
                authorName: c.from?.name || "Ẩn danh",
                authorId: c.from?.id,
                message: c.message || "",
                created_time: c.created_time
            }));
            await Post.findByIdAndUpdate(currentPost._id, { $push: { commentsDetail: { $each: initialBatch } } });
        }

        let totalScanned = commentsList.length;

        // Vòng lặp tải thêm (Pagination)
        if (nextCmtUrl) {
            console.log("🚀 Đang tải thêm comment trang sau...");
            while (nextCmtUrl) {
                try {
                    const resCmt = await axios.get(nextCmtUrl);
                    const batch = resCmt.data.data || [];

                    if (batch.length > 0) {
                        const cleanBatch = batch.map(c => ({
                            commentId: c.id,
                            authorName: c.from?.name || "Ẩn danh",
                            authorId: c.from?.id,
                            message: c.message || "",
                            created_time: c.created_time
                        }));
                        await Post.findByIdAndUpdate(currentPost._id, { $push: { commentsDetail: { $each: cleanBatch } } });
                        totalScanned += cleanBatch.length;
                        console.log(`✅ +${cleanBatch.length} cmt`);
                    }
                    nextCmtUrl = resCmt.data.paging?.next;
                    await sleep(300);
                } catch (e) {
                    console.log("⚠️ Hết trang hoặc lỗi nhẹ:", e.message);
                    break;
                }
            }
        }

        // Cập nhật thống kê cuối cùng
        if (totalScanned > stats.comments) {
            await Post.findByIdAndUpdate(currentPost._id, { "stats.comments": totalScanned });
        }
        
        res.json({ msg: "Hoàn tất", total_scanned: totalScanned, data: await Post.findById(currentPost._id) });

    } catch (error) {
        console.error("❌ Lỗi Server:", error.message);
        res.status(500).json({ msg: "Lỗi hệ thống", detail: error.message });
    }
};
//Hàm lấy lịch sử đã quét
exports.getScanHistory = async (req, res) => {
    try {
        if (!req.user) return res.status(401).json({ msg: "Chưa đăng nhập" });

        const page = parseInt(req.query.page) || 1;
        const limit = 5; 
        const skip = (page - 1) * limit;

        // Đếm tổng số bài
        const totalPosts = await Post.countDocuments({ userId: req.user._id });

        // Lấy dữ liệu
        const history = await Post.find({ userId: req.user._id })
                                  .sort({ updatedAt: -1 })
                                  .skip(skip)
                                  .limit(limit);

        // Tính tổng số trang (Nếu totalPosts = 0 thì vẫn cho totalPages = 1 để không bị lỗi chia 0)
        const totalPages = Math.ceil(totalPosts / limit) || 1;

        res.json({
            success: true,
            data: history,
            pagination: {
                currentPage: page,
                totalPages: totalPages,
                totalItems: totalPosts
            }
        });

    } catch (error) {
        console.error("Lỗi lấy lịch sử:", error);
        res.status(500).json({ error: "Lỗi Server" });
    }
};