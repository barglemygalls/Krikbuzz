import type { MatchRepository, MatchService } from './match.types.js'

export function createMatchService(repository: MatchRepository): MatchService {
  return {
    async listMatches() {
      return repository.listMatches()
    },
    async getMatch(id) {
      return repository.getMatch(id)
    },
    async getBallsAfter(matchId, since) {
      if (!await repository.matchExists(matchId)) return null
      return repository.listBallsAfter(matchId, since)
    },
    async getScorecard(matchId) {
      if (!await repository.matchExists(matchId)) return null
      return repository.getScorecard(matchId)
    },
    async getBallPage(matchId, since, through, limit) {
      if (!await repository.matchExists(matchId)) return null
      return repository.listBallPage(matchId, since, through, limit)
    },
  }
}
