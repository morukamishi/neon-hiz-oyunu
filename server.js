// =========================================================
// NEON HIZ - MERKEZİ SOCKET.IO YARIŞ SUNUCUSU
// Çalıştırmak için:
//   npm init -y
//   npm install express socket.io
//   node server.js
// =========================================================

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);

// Farklı portlardan/cihazlardan (telefon, tablet, tarayıcı) erişime izin ver
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    }
});

// Aynı klasörde index.html varsa doğrudan servis et
app.use(express.static(__dirname));

// Ücretsiz hosting platformlarının sağlık kontrolü (health check) için yanıt ver
app.get('/health', (req, res) => {
    res.status(200).json({ ok: true, rooms: rooms.size });
});

const PORT = process.env.PORT || 3000;
const TOTAL_LAPS = 3;
const MAX_PLAYERS = 4;

// Odalar: roomCode -> { code, hostId, phase, players: [], countdownTimer: null, countdownVal: 3, raceStartTime: 0 }
const rooms = new Map();

function generateCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    do {
        code = '';
        for (let i = 0; i < 5; i++) {
            code += chars.charAt(Math.floor(Math.random() * chars.length));
        }
    } while (rooms.has(code));
    return code;
}

function createInitialPlayer(socketId, name, color, slotIndex) {
    const row = Math.floor(slotIndex / 2);
    const col = slotIndex % 2 === 0 ? -1 : 1;
    const lateralOffset = col * 42;
    const backOffset = -row * 56 - 24;

    return {
        id: socketId,
        name: String(name || 'Pilot').slice(0, 12),
        color: color || '#22d3ee',
        x: backOffset,
        y: -520 + lateralOffset,
        vx: 0,
        vy: 0,
        angle: 0,
        speed: 0,
        lap: 1,
        checkpoint: 0,
        totalProgress: 0,
        finished: false,
        finishTime: null,
        input: { up: false, down: false, left: false, right: false }
    };
}

function getRoomPublicState(room) {
    return {
        code: room.code,
        hostId: room.hostId,
        phase: room.phase,
        players: room.players.map((p) => ({
            id: p.id,
            name: p.name,
            color: p.color,
            x: p.x,
            y: p.y,
            vx: p.vx,
            vy: p.vy,
            angle: p.angle,
            speed: p.speed,
            lap: p.lap,
            checkpoint: p.checkpoint,
            totalProgress: p.totalProgress,
            finished: p.finished,
            finishTime: p.finishTime
        }))
    };
}

function leaveCurrentRoom(socket) {
    const roomCode = socket.data.roomCode;
    if (!roomCode) return;

    const room = rooms.get(roomCode);
    socket.leave(roomCode);
    socket.data.roomCode = null;

    if (!room) return;

    room.players = room.players.filter((p) => p.id !== socket.id);

    if (room.players.length === 0) {
        if (room.countdownTimer) clearInterval(room.countdownTimer);
        rooms.delete(roomCode);
        console.log(`[ODA KAPANDI] ${roomCode}`);
        return;
    }

    // Host ayrıldıysa sıradaki oyuncuyu yeni Host yap
    if (room.hostId === socket.id) {
        room.hostId = room.players[0].id;
    }

    io.to(roomCode).emit('room_update', getRoomPublicState(room));
}

io.on('connection', (socket) => {
    console.log(`[BAĞLANDI] ${socket.id}`);

    // ODA KUR
    socket.on('create_room', ({ name, color } = {}) => {
        leaveCurrentRoom(socket);

        const code = generateCode();
        const player = createInitialPlayer(socket.id, name || 'Host', color, 0);

        const room = {
            code,
            hostId: socket.id,
            phase: 'lobby', // 'lobby' | 'countdown' | 'racing' | 'finished'
            players: [player],
            countdownTimer: null,
            countdownVal: 3,
            raceStartTime: 0
        };

        rooms.set(code, room);
        socket.join(code);
        socket.data.roomCode = code;

        console.log(`[ODA KURULDU] ${code} -> ${player.name}`);
        socket.emit('room_joined', {
            yourId: socket.id,
            state: getRoomPublicState(room)
        });
    });

    // ODAYA KATIL
    socket.on('join_room', ({ code, name, color } = {}) => {
        const cleanCode = String(code || '').trim().toUpperCase();
        const room = rooms.get(cleanCode);

        if (!room) {
            socket.emit('room_error', { message: 'Bu kodla aktif bir oda bulunamadı.' });
            return;
        }
        if (room.players.length >= MAX_PLAYERS) {
            socket.emit('room_error', { message: 'Oda dolu (Maksimum 4 oyuncu).' });
            return;
        }

        leaveCurrentRoom(socket);

        const player = createInitialPlayer(socket.id, name || 'Misafir', color, room.players.length);
        room.players.push(player);
        socket.join(cleanCode);
        socket.data.roomCode = cleanCode;

        console.log(`[ODAYA KATILDI] ${cleanCode} <- ${player.name}`);
        socket.emit('room_joined', {
            yourId: socket.id,
            state: getRoomPublicState(room)
        });
        io.to(cleanCode).emit('room_update', getRoomPublicState(room));
    });

    // YARIŞI BAŞLAT (Sadece Host)
    socket.on('start_race', () => {
        const roomCode = socket.data.roomCode;
        const room = roomCode ? rooms.get(roomCode) : null;
        if (!room || room.hostId !== socket.id) return;

        if (room.countdownTimer) clearInterval(room.countdownTimer);

        room.players = room.players.map((p, idx) => {
            const fresh = createInitialPlayer(p.id, p.name, p.color, idx);
            fresh.input = p.input;
            return fresh;
        });

        room.phase = 'countdown';
        room.countdownVal = 3;
        io.to(roomCode).emit('countdown_tick', { value: room.countdownVal });

        room.countdownTimer = setInterval(() => {
            room.countdownVal -= 1;
            if (room.countdownVal > 0) {
                io.to(roomCode).emit('countdown_tick', { value: room.countdownVal });
            } else {
                clearInterval(room.countdownTimer);
                room.countdownTimer = null;
                room.phase = 'racing';
                room.raceStartTime = Date.now();
                io.to(roomCode).emit('countdown_tick', { value: 0 });
                io.to(roomCode).emit('race_started', getRoomPublicState(room));
            }
        }, 1000);
    });

    // LOBİYE DÖN (Sadece Host)
    socket.on('return_to_lobby', () => {
        const roomCode = socket.data.roomCode;
        const room = roomCode ? rooms.get(roomCode) : null;
        if (!room || room.hostId !== socket.id) return;

        if (room.countdownTimer) clearInterval(room.countdownTimer);
        room.phase = 'lobby';
        room.players = room.players.map((p, idx) => {
            const fresh = createInitialPlayer(p.id, p.name, p.color, idx);
            fresh.input = p.input;
            return fresh;
        });

        io.to(roomCode).emit('room_update', getRoomPublicState(room));
    });

    // OYUNCU TUŞ GİRDİSİ
    socket.on('player_input', (input) => {
        const roomCode = socket.data.roomCode;
        const room = roomCode ? rooms.get(roomCode) : null;
        if (!room) return;

        const player = room.players.find((p) => p.id === socket.id);
        if (!player || !input) return;

        player.input = {
            up: Boolean(input.up),
            down: Boolean(input.down),
            left: Boolean(input.left),
            right: Boolean(input.right)
        };
    });

    // İSTEMCİ FİZİK / DURUM SENKRONİZASYONU (Merkezi dağıtım)
    socket.on('sync_state', (snapshot) => {
        const roomCode = socket.data.roomCode;
        const room = roomCode ? rooms.get(roomCode) : null;
        if (!room || room.hostId !== socket.id) return;

        if (snapshot && Array.isArray(snapshot.players)) {
            snapshot.players.forEach((sp) => {
                const target = room.players.find((p) => p.id === sp.id);
                if (target) {
                    target.x = sp.x;
                    target.y = sp.y;
                    target.vx = sp.vx;
                    target.vy = sp.vy;
                    target.angle = sp.angle;
                    target.speed = sp.speed;
                    target.lap = sp.lap;
                    target.checkpoint = sp.checkpoint;
                    target.totalProgress = sp.totalProgress;
                    target.finished = sp.finished;
                    target.finishTime = sp.finishTime;
                }
            });
        }

        if (snapshot && snapshot.phase) {
            room.phase = snapshot.phase;
        }

        socket.to(roomCode).emit('state_broadcast', {
            phase: room.phase,
            players: getRoomPublicState(room).players,
            skidMarks: Array.isArray(snapshot?.skidMarks) ? snapshot.skidMarks.slice(-100) : []
        });
    });

    // ODADAN AYRIL / BAĞLANTI KOPMA
    socket.on('leave_room', () => {
        leaveCurrentRoom(socket);
    });

    socket.on('disconnect', () => {
        console.log(`[AYRILDI] ${socket.id}`);
        leaveCurrentRoom(socket);
    });
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`Neon Hız Merkezi Sunucusu çalışıyor -> http://localhost:${PORT}`);
});