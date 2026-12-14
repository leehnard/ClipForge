export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: string;
  isDemo: boolean;
}

export interface AuthProvider {
  getCurrentUser(): Promise<SessionUser | null>;
  signInWithCredentials(email: string, password: string): Promise<SessionUser>;
  registerUser(input: {
    email: string;
    name: string;
    password: string;
  }): Promise<SessionUser>;
  signInDemoUser(): Promise<SessionUser>;
  signOut(): Promise<void>;
}
