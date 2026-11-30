import { NOT_AVAILABLE_IN_EDITION } from '@teros/shared'
import type { UserService } from '../../../auth/user-service'
import { HandlerError } from '../../../ws-framework/WsRouter'

export interface EvaluationConsentState {
  evaluationOptIn: boolean
  evaluationConsentAt?: string
  evaluationConsentVersion?: string
}

export function createSetEvaluationConsentHandler(_userService: UserService) {
  return async function setEvaluationConsent(): Promise<EvaluationConsentState> {
    throw new HandlerError(NOT_AVAILABLE_IN_EDITION, 'This install does not offer this setting.')
  }
}
