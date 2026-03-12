const redis = require('redis');
require('dotenv').config();

const redisClient = redis.createClient({ url: process.env.REDIS_URL });
redisClient.connect();

const STABILITY_ALPHA = 0.3;

async function getBeliefState(userId, topic) {
  const key = `belief:${userId}:${topic}`;
  const raw = await redisClient.get(key);
  return raw ? JSON.parse(raw) : {
    position: 'uncertain',
    confidence: 0.5,
    sessionCount: 0,
    history: []
  };
}

async function updateBeliefState(userId, topic, newObservation, userConsistency) {
  const current = await getBeliefState(userId, topic);

  // Kalman-style weighted update
  // More consistent users get lower alpha (slower to update)
  const alpha = userConsistency > 0.8
    ? STABILITY_ALPHA
    : STABILITY_ALPHA * 1.5;

  const isContradiction =
    current.position !== 'uncertain' &&
    current.position !== newObservation.position;

  const updated = {
    position: newObservation.position,
    confidence: alpha * newObservation.confidence +
                (1 - alpha) * current.confidence,
    sessionCount: current.sessionCount + 1,
    uncertaintyFlag: isContradiction && userConsistency > 0.8,
    history: [
      ...current.history.slice(-9),
      {
        position: newObservation.position,
        confidence: newObservation.confidence,
        timestamp: new Date().toISOString()
      }
    ]
  };

  const key = `belief:${userId}:${topic}`;
  await redisClient.set(key, JSON.stringify(updated));
  return { updated, isContradiction };
}

async function getUserConsistency(userId) {
  // Returns 0-1 score based on how stable the user's positions have been
  const keys = await redisClient.keys(`belief:${userId}:*`);
  if (keys.length === 0) return 0.5;

  let totalFlips = 0;
  let totalSessions = 0;

  for (const key of keys) {
    const state = JSON.parse(await redisClient.get(key));
    const history = state.history;
    totalSessions += history.length;
    for (let i = 1; i < history.length; i++) {
      if (history[i].position !== history[i-1].position) totalFlips++;
    }
  }

  return totalSessions > 1
    ? 1 - (totalFlips / (totalSessions - 1))
    : 0.5;
}

module.exports = { getBeliefState, updateBeliefState, getUserConsistency };
