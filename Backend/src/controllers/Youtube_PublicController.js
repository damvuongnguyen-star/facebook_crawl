const axios = require('axios');
const Channel = require('../models/Channel');

// Hàm format số view 
const formatViews = (views) => {
    return views ? parseInt(views).toLocaleString('vi-VN') : '0';
};

// ==========================================
// 1. HÀM QUÉT KÊNH
// ==========================================
exports.getDataByUrl = async (req, res) => {
    try {
        let { url } = req.body; 
        const apiKey = process.env.YOUTUBE_API_KEY;

        if (!apiKey) {
            console.error("❌ LỖI: Chưa có YOUTUBE_API_KEY trong file .env");
            return res.status(500).send("Lỗi Server: Thiếu API Key");
        }

        if (!url) return res.status(400).send('Vui lòng nhập URL!');
        url = url.trim(); 

        let params = { 
            part: 'snippet,statistics,contentDetails',
            key: apiKey 
        };

        // Logic phân loại Link 
        if (url.includes('@')) {
            const handle = url.split('@')[1].split('/')[0].split('?')[0];
            params.forHandle = '@' + handle; 
        } 
        else if (url.includes('channel/')) {
            params.id = url.split('channel/')[1].split('/')[0].split('?')[0];
        } 
        else {
            params.id = url;
        }

        console.log(" Đang gọi Google API (Kênh)...");
        const response = await axios.get('https://www.googleapis.com/youtube/v3/channels', { params });

        // Kiểm tra kết quả
        if (!response.data.items || response.data.items.length === 0) {
            return res.status(404).send(`<h3>Không tìm thấy kênh!</h3><a href="http://localhost:3000/youtube_input.html">Thử lại</a>`);
        }

        const dataItem = response.data.items[0];
        console.log(" Đã tìm thấy kênh:", dataItem.snippet.title);

        // Lưu vào Database
        const savedDb = await Channel.findOneAndUpdate(
            { channelId: dataItem.id },
            {
                title: dataItem.snippet.title,
                data: dataItem 
            },
            { upsert: true, new: true }
        );

        // Đóng gói dữ liệu
        const info = savedDb.data;
        const subCount = info.statistics.hiddenSubscriberCount ? "Đã ẩn" : info.statistics.subscriberCount;
        
        //  Lấy ID Playlist chứa toàn bộ video upload
        const uploadsId = dataItem.contentDetails.relatedPlaylists.uploads;

        const urlParams = new URLSearchParams({
            name: info.snippet.title,
            avatar: info.snippet.thumbnails.medium.url,
            subs: subCount,
            views: info.statistics.viewCount,
            videos: info.statistics.videoCount,
            id: savedDb.channelId,
            uploadsId: uploadsId // Truyền cái này sang Frontend để gọi API getVideos
        });

        // Chuyển hướng về Frontend
        const redirectUrl = `http://localhost:3000/youtube_result?${urlParams.toString()}`;
        console.log("🔄 Đang chuyển hướng về:", redirectUrl);
        
        res.redirect(redirectUrl);

    } catch (err) {
        console.error("❌ Lỗi Server:", err.response ? err.response.data : err.message);
        if (err.response && err.response.status === 400) {
             return res.status(400).send(`<h3>Lỗi API Key hoặc Tham số!</h3><p>${JSON.stringify(err.response.data)}</p>`);
        }
        return res.status(500).send(`<h3>Lỗi Server!</h3><a href="http://localhost:3000/youtube_input.html">Quay lại</a>`);
    }
};

// ==========================================
// 2. HÀM LẤY DANH SÁCH VIDEO 
// ==========================================
exports.getVideos = async (req, res) => {
    try {
        const { uploadsId } = req.query;
        const apiKey = process.env.YOUTUBE_API_KEY;
        
        if (!uploadsId) return res.status(400).json({ msg: "Thiếu uploadsId" });

        console.log("🚀 Bắt đầu quét TOÀN BỘ video...");

        let allVideos = [];
        let nextPageToken = '';
        let loopCount = 0;
        const MAX_LOOPS = 10; // Giới hạn 10 vòng (500 video) để tránh treo server quá lâu. 
        // Có thể bị time out


        // BƯỚC 1: VÒNG LẶP LẤY HẾT VIDEO ID TỪ PLAYLIST
        do {
            const plParams = {
                part: 'snippet',
                playlistId: uploadsId,
                maxResults: 50, // Max của Google
                key: apiKey,
                pageToken: nextPageToken
            };

            const plRes = await axios.get('https://www.googleapis.com/youtube/v3/playlistItems', { params: plParams });
            const items = plRes.data.items || [];
            
            // Chỉ lấy thông tin cơ bản
            items.forEach(item => {
                allVideos.push({
                    id: item.snippet.resourceId.videoId,
                    title: item.snippet.title,
                    thumbnail: item.snippet.thumbnails.medium?.url || item.snippet.thumbnails.default?.url,
                    publishedAt: item.snippet.publishedAt,
                    views: 0 // Sẽ lấy sau
                });
            });

            nextPageToken = plRes.data.nextPageToken;
            loopCount++;
            console.log(`- Đã quét trang ${loopCount}: Tổng ${allVideos.length} video...`);

        } while (nextPageToken && loopCount < MAX_LOOPS);

        // BƯỚC 2: LẤY VIEW COUNT
        // Vì API videos chỉ nhận tối đa 50 ID một lúc, ta phải cắt nhỏ mảng allVideos
        console.log(`📦 Đang lấy view cho ${allVideos.length} video...`);
        
        // Tạo mảng các promise để chạy song song cho nhanh
        const videoIds = allVideos.map(v => v.id);
        const chunkParams = [];
        
        while (videoIds.length > 0) {
            const chunk = videoIds.splice(0, 50); // Cắt 50 ID
            chunkParams.push(chunk.join(','));
        }

        // Gọi API Views song song
        const viewRequests = chunkParams.map(ids => 
            axios.get('https://www.googleapis.com/youtube/v3/videos', {
                params: { part: 'statistics', id: ids, key: apiKey }
            })
        );

        const viewResponses = await Promise.all(viewRequests);

        // Map view vào danh sách video gốc
        const statsMap = {};
        viewResponses.forEach(res => {
            if (res.data.items) {
                res.data.items.forEach(v => {
                    statsMap[v.id] = v.statistics.viewCount;
                });
            }
        });

        // Cập nhật lại view cho mảng allVideos
        allVideos = allVideos.map(v => ({
            ...v,
            views: formatViews(statsMap[v.id])
        }));

        console.log("✅ Hoàn tất! Trả về client.");
        
        // Trả về toàn bộ danh sách 
        res.json({ 
            total: allVideos.length,
            videos: allVideos 
        });

    } catch (err) {
        console.error("❌ Lỗi Crawl:", err.message);
        res.status(500).json({ msg: "Lỗi Server khi crawl", error: err.message });
    }
};