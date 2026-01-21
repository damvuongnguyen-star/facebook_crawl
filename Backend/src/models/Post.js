const mongoose = require('mongoose');

const PostSchema = new mongoose.Schema({
    // Định nghĩa
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    facebookPostId: String,
    content: String,
    image: String,
    
    // Thống kê số lượng 
    stats: {
        likes: Number,
        comments: Number,
        shares: Number
    },

    // Lưu chi tiết nội dung Comment 
    commentsDetail: [{
        commentId: String,
        authorName: String, 
        authorId: String,   
        message: String,    
        created_time: Date  
    }],

    scannedAt: { type: Date, default: Date.now }

}, { 
    timestamps: true 
});

module.exports = mongoose.model('Post', PostSchema);