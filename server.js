const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));

const rooms = {};

function makeRoomCode() {
  let code;
  do {
    code = String(Math.floor(1000 + Math.random() * 9000));
  } while (rooms[code]);
  return code;
}

function makeDeck() {
  const deck = [];

  for (let i = 0; i < 6; i++) {
    deck.push("A", "K", "Q");
  }

  deck.push("JOKER", "JOKER");

  return deck.sort(() => Math.random() - 0.5);
}

function getRoomBySocket(socket) {
  const roomCode = socket.data.roomCode;
  if (!roomCode) return null;
  return rooms[roomCode] || null;
}

function getPlayerBySocket(room, socket) {
  return room.players.find((p) => p.id === socket.id);
}

function getAlivePlayers(room) {
  return room.players.filter((p) => p.alive);
}

function getActivePlayers(room) {
  return room.players.filter((p) => p.alive && p.hand.length > 0);
}

function getCurrentPlayer(room) {
  const active = getActivePlayers(room);

  if (active.length === 0) return null;

  if (room.currentTurn >= active.length) {
    room.currentTurn = 0;
  }

  return active[room.currentTurn];
}

function getPublicPlayers(room) {
  const currentPlayer = getCurrentPlayer(room);

  return room.players.map((p) => {
    const denominator = Math.max(1, 6 - p.rouletteShots);

    return {
      name: p.name,
      cardCount: p.hand.length,
      alive: p.alive,
      isHost: p.isHost,
      rouletteShots: p.rouletteShots,
      rouletteChanceText: p.alive ? `1/${denominator}` : "DEAD",
      isTurn: currentPlayer ? currentPlayer.id === p.id : false,
    };
  });
}

function sendState(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  const currentPlayer = getCurrentPlayer(room);
  const publicPlayers = getPublicPlayers(room);

  room.players.forEach((player, index) => {
    const denominator = Math.max(1, 6 - player.rouletteShots);

    io.to(player.id).emit("state", {
      roomCode,
      you: {
        name: player.name,
        hand: player.hand,
        alive: player.alive,
        isHost: player.isHost,
        index,
        rouletteShots: player.rouletteShots,
        rouletteChanceText: player.alive ? `1/${denominator}` : "DEAD",
      },
      players: publicPlayers,
      currentTurnPlayerName: currentPlayer ? currentPlayer.name : "",
      targetRank: room.targetRank,
      lastPlay: room.lastPlay
        ? {
            playerName: room.lastPlay.playerName,
            count: room.lastPlay.count,
            claimedRank: room.lastPlay.claimedRank,
          }
        : null,
      gameStarted: room.gameStarted,
      gameOver: room.gameOver,
      winnerName: room.winnerName,
      message: room.message,
      roulette: room.roulette,
    });
  });
}

function cleanupEmptyRoom(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  if (room.players.length === 0) {
    delete rooms[roomCode];
  }
}

function endGame(room, winnerName) {
  room.gameStarted = false;
  room.gameOver = true;
  room.winnerName = winnerName || "";
  room.targetRank = null;
  room.lastPlay = null;

  room.players.forEach((p) => {
    p.hand = [];
  });

  room.message = winnerName
    ? `${winnerName} е последният оцелял и печели!`
    : "Играта приключи.";
}

function checkForWinner(room) {
  const alive = getAlivePlayers(room);

  if (room.gameStarted && alive.length <= 1) {
    endGame(room, alive[0] ? alive[0].name : "");
    return true;
  }

  return false;
}

function startNewRound(room, keepMessage) {
  const alive = getAlivePlayers(room);

  if (alive.length <= 1) {
    endGame(room, alive[0] ? alive[0].name : "");
    return;
  }

  const deck = makeDeck();
  const targetRanks = ["A", "K", "Q"];

  room.targetRank = targetRanks[Math.floor(Math.random() * targetRanks.length)];
  room.lastPlay = null;
 
const aliveForTurn = getAlivePlayers(room);
room.currentTurn = aliveForTurn.length > 0
  ? Math.floor(Math.random() * aliveForTurn.length)
  : 0;

  room.players.forEach((p) => {
    if (p.alive) {
      p.hand = deck.splice(0, 5);
    } else {
      p.hand = [];
    }
  });

  room.message = keepMessage || "Нов рунд. Живите играчи получиха нови карти.";
}

function startGame(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  if (room.players.length < 2) {
    room.message = "Трябват поне 2 играча.";
    sendState(roomCode);
    return;
  }

  room.gameStarted = true;
  room.gameOver = false;
  room.winnerName = "";
  room.message = "Играта започна.";
  room.roulette = null;
  room.lastPlay = null;
  room.currentTurn = 0;

  room.players.forEach((p) => {
    p.alive = true;
    p.rouletteShots = 0;
    p.hand = [];
  });

  startNewRound(room, "Играта започна. Първи рунд.");
  sendState(roomCode);
}

function moveTurnToNextActive(room) {
  const active = getActivePlayers(room);

  if (active.length === 0) {
    startNewRound(room, "Всички останаха без карти. Нов рунд.");
    return;
  }

  if (active.length === 1) {
    return;
  }

  room.currentTurn = (room.currentTurn + 1) % active.length;
}

function fixTurn(room) {
  const active = getActivePlayers(room);

  if (active.length === 0) {
    startNewRound(room, "Всички останаха без карти. Нов рунд.");
    return;
  }

  if (room.currentTurn >= active.length) {
    room.currentTurn = 0;
  }
}

function runRussianRoulette(roomCode, punishedPlayerId, reasonText) {
  const room = rooms[roomCode];
  if (!room || !room.gameStarted || room.gameOver) return;

  const player = room.players.find((p) => p.id === punishedPlayerId);
  if (!player || !player.alive) return;

  const denominator = Math.max(1, 6 - player.rouletteShots);
  const roll = Math.floor(Math.random() * denominator) + 1;
  const died = roll === 1;
  const chanceText = `1/${denominator}`;

  player.rouletteShots += 1;

  if (died) {
    player.alive = false;
    player.hand = [];

    room.roulette = {
      active: true,
      playerName: player.name,
      chanceText,
      result: "dead",
      title: "BOOM!",
      text: `${player.name} бе застрелян и прегазен от Ibiza.`,
      reasonText,
    };

    room.message = `${player.name} бе застрелян и прегазен от Ibiza.`;
    io.to(roomCode).emit("sound", "shot");
  } else {
    const nextDenominator = Math.max(1, 6 - player.rouletteShots);

    room.roulette = {
      active: true,
      playerName: player.name,
      chanceText,
      result: "safe",
      title: "CLICK...",
      text: `${player.name} оцеля. Следващият му шанс е 1/${nextDenominator}.`,
      reasonText,
    };

    room.message = `${player.name} оцеля. Следващият му шанс е 1/${nextDenominator}.`;
    io.to(roomCode).emit("sound", "click");
  }

  room.lastPlay = null;

  const rouletteResult = room.roulette;
  const alivePlayers = getAlivePlayers(room);

  if (alivePlayers.length <= 1) {
    endGame(room, alivePlayers[0] ? alivePlayers[0].name : "");
    room.roulette = rouletteResult;
  } else {
    startNewRound(room, "Рулетката приключи. Нов рунд за всички живи.");
    room.roulette = rouletteResult;
  }

  sendState(roomCode);
}

function checkRoundAfterPlay(roomCode) {
  const room = rooms[roomCode];
  if (!room || !room.gameStarted || room.gameOver) return;

  const alive = getAlivePlayers(room);
  const active = getActivePlayers(room);

  if (alive.length <= 1) {
    endGame(room, alive[0] ? alive[0].name : "");
    sendState(roomCode);
    return;
  }

  if (active.length === 0) {
    startNewRound(room, "Всички останаха без карти. Нов рунд.");
    sendState(roomCode);
    return;
  }

  if (active.length === 1 && alive.length >= 2) {
    const lastWithCards = active[0];

    runRussianRoulette(
      roomCode,
      lastWithCards.id,
      `${lastWithCards.name} остана последен с карти.`
    );
    return;
  }

  fixTurn(room);
  sendState(roomCode);
}

io.on("connection", (socket) => {
  socket.on("createRoom", (name) => {
    const roomCode = makeRoomCode();

    rooms[roomCode] = {
      code: roomCode,
      players: [],
      currentTurn: 0,
      targetRank: null,
      lastPlay: null,
      gameStarted: false,
      gameOver: false,
      winnerName: "",
      message: "Стаята е създадена.",
      roulette: null,
    };

    socket.data.roomCode = roomCode;
    socket.join(roomCode);

    rooms[roomCode].players.push({
      id: socket.id,
      name: name || "Host",
      hand: [],
      alive: true,
      isHost: true,
      rouletteShots: 0,
    });

    socket.emit("roomCreated", roomCode);
    sendState(roomCode);
  });

  socket.on("joinRoom", ({ name, roomCode }) => {
    roomCode = String(roomCode || "").trim();

    const room = rooms[roomCode];

    if (!room) {
      socket.emit("errorMessage", "Няма такава стая.");
      return;
    }

    if (room.players.length >= 4) {
      socket.emit("errorMessage", "Стаята е пълна. Максимум 4 играча.");
      return;
    }

    if (room.gameStarted) {
      socket.emit("errorMessage", "Играта вече е започнала.");
      return;
    }

    socket.data.roomCode = roomCode;
    socket.join(roomCode);

    room.players.push({
      id: socket.id,
      name: name || "Player",
      hand: [],
      alive: true,
      isHost: false,
      rouletteShots: 0,
    });

    room.message = `${name || "Player"} влезе в стаята.`;
    sendState(roomCode);
  });

  socket.on("leaveRoom", () => {
    const room = getRoomBySocket(socket);
    if (!room) return;

    const roomCode = room.code;
    const leavingPlayer = getPlayerBySocket(room, socket);

    room.players = room.players.filter((p) => p.id !== socket.id);
    socket.leave(roomCode);
    socket.data.roomCode = null;

    if (leavingPlayer && leavingPlayer.isHost && room.players.length > 0) {
      room.players[0].isHost = true;
      room.message = `${room.players[0].name} е новият host.`;
    }

    if (room.players.length > 0) {
      checkRoundAfterPlay(roomCode);
    }

    sendState(roomCode);
    cleanupEmptyRoom(roomCode);
  });

  socket.on("start", () => {
    const room = getRoomBySocket(socket);
    if (!room) return;

    const player = getPlayerBySocket(room, socket);
    if (!player || !player.isHost) return;

    startGame(room.code);
  });

  socket.on("restart", () => {
    const room = getRoomBySocket(socket);
    if (!room) return;

    const player = getPlayerBySocket(room, socket);
    if (!player || !player.isHost) return;

    startGame(room.code);
  });

  socket.on("playCards", (cardIndexes) => {
    const room = getRoomBySocket(socket);
    if (!room || !room.gameStarted || room.gameOver) return;

    const currentPlayer = getCurrentPlayer(room);

    if (!currentPlayer || currentPlayer.id !== socket.id) return;
    if (!currentPlayer.alive) return;

    if (!Array.isArray(cardIndexes) || cardIndexes.length < 1 || cardIndexes.length > 3) return;

    const uniqueIndexes = [...new Set(cardIndexes)];
    if (uniqueIndexes.length !== cardIndexes.length) return;

    const badIndex = uniqueIndexes.some(
      (i) => typeof i !== "number" || i < 0 || i >= currentPlayer.hand.length
    );

    if (badIndex) return;

    const selectedCards = uniqueIndexes.map((i) => currentPlayer.hand[i]);

    uniqueIndexes
      .sort((a, b) => b - a)
      .forEach((i) => {
        currentPlayer.hand.splice(i, 1);
      });

    room.lastPlay = {
      playerId: currentPlayer.id,
      playerName: currentPlayer.name,
      cards: selectedCards,
      count: selectedCards.length,
      claimedRank: room.targetRank,
    };

    room.roulette = null;
    room.message = `${currentPlayer.name} твърди, че е сложил ${selectedCards.length} x ${room.targetRank}.`;

    io.to(room.code).emit("sound", "card");

    moveTurnToNextActive(room);
    checkRoundAfterPlay(room.code);
  });

  socket.on("callLiar", () => {
    const room = getRoomBySocket(socket);
    if (!room || !room.gameStarted || room.gameOver || !room.lastPlay) return;

    const caller = getPlayerBySocket(room, socket);
    if (!caller || !caller.alive || caller.hand.length === 0) return;

    const accused = room.players.find((p) => p.id === room.lastPlay.playerId);
    if (!accused || !accused.alive) return;
    if (caller.id === accused.id) return;

    const lied = room.lastPlay.cards.some(
      (card) => card !== room.targetRank && card !== "JOKER"
    );

    io.to(room.code).emit("sound", "liar");

    if (lied) {
      runRussianRoulette(
        room.code,
        accused.id,
        `${accused.name} беше хванат в лъжа.`
      );
    } else {
      runRussianRoulette(
        room.code,
        caller.id,
        `${caller.name} обвини грешно.`
      );
    }
  });

  socket.on("clearRoulette", () => {
    const room = getRoomBySocket(socket);
    if (!room) return;

    room.roulette = null;
    sendState(room.code);
  });

  socket.on("disconnect", () => {
    const room = getRoomBySocket(socket);
    if (!room) return;

    const roomCode = room.code;
    const disconnectedPlayer = getPlayerBySocket(room, socket);

    room.players = room.players.filter((p) => p.id !== socket.id);

    if (disconnectedPlayer && disconnectedPlayer.isHost && room.players.length > 0) {
      room.players[0].isHost = true;
      room.message = `${room.players[0].name} е новият host.`;
    }

    if (room.players.length > 0) {
      checkRoundAfterPlay(roomCode);
    }

    sendState(roomCode);
    cleanupEmptyRoom(roomCode);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Ibiza Cards running on http://localhost:${PORT}`);
});
