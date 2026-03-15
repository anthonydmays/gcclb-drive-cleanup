import { google } from 'googleapis';
import type { OAuth2Client } from 'google-auth-library';
import * as fs from 'fs';

const SCOPES = ['https://www.googleapis.com/auth/drive'];

export async function getAuthClient(credentialsPath: string): Promise<OAuth2Client> {
  if (!fs.existsSync(credentialsPath)) {
    throw new Error(`Service account credentials not found at: ${credentialsPath}`);
  }

  const auth = new google.auth.GoogleAuth({
    keyFile: credentialsPath,
    scopes: SCOPES,
  });

  return auth.getClient() as Promise<OAuth2Client>;
}
