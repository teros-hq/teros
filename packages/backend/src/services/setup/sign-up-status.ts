export interface SignUpStatus {
  emailCode: boolean
}

export function signUpStatus(cloud: boolean, emailConfigured: boolean): SignUpStatus {
  return { emailCode: cloud || emailConfigured }
}
