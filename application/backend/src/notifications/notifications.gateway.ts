import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { ACCESS_TOKEN_COOKIE } from '@/common/cookies';
import type { AuthenticatedUser } from '@/common/interfaces/authenticated-user.interface';

const CORS_ORIGINS = (process.env.CORS_ORIGINS || 'http://localhost:3000')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

@WebSocketGateway({
  cors: {
    origin: CORS_ORIGINS,
    credentials: true,
  },
  namespace: '/ws',
})
export class NotificationsGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;
  private readonly logger = new Logger(NotificationsGateway.name);
  private userSockets = new Map<string, Set<string>>();

  constructor(private readonly jwtService: JwtService) {}

  async handleConnection(client: Socket) {
    const token = this.extractAccessToken(client);
    if (!token) {
      this.logger.warn(`Rejected unauthenticated socket: ${client.id}`);
      client.disconnect(true);
      return;
    }

    try {
      const payload = await this.jwtService.verifyAsync<AuthenticatedUser>(token);
      if (!payload?.id) {
        throw new Error('Missing user id');
      }

      // Never trust client-supplied auth.userId. The room is derived from the
      // verified access token instead.
      client.data.userId = payload.id;
      client.join(`user:${payload.id}`);

      const sockets = this.userSockets.get(payload.id) ?? new Set();
      sockets.add(client.id);
      this.userSockets.set(payload.id, sockets);
      this.logger.log(`Client connected: ${client.id} (user: ${payload.id})`);
    } catch {
      this.logger.warn(`Rejected invalid socket token: ${client.id}`);
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    const userId = client.data?.userId as string | undefined;
    if (userId) {
      const sockets = this.userSockets.get(userId);
      sockets?.delete(client.id);
      if (sockets?.size === 0) this.userSockets.delete(userId);
    }
    this.logger.log(`Client disconnected: ${client.id}`);
  }

  private extractAccessToken(client: Socket): string | undefined {
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken) {
      return authToken;
    }

    const cookieHeader = client.handshake.headers?.cookie;
    if (!cookieHeader) {
      return undefined;
    }

    for (const part of cookieHeader.split(';')) {
      const separator = part.indexOf('=');
      if (separator < 0) continue;
      const name = part.slice(0, separator).trim();
      if (name === ACCESS_TOKEN_COOKIE) {
        return decodeURIComponent(part.slice(separator + 1).trim());
      }
    }

    return undefined;
  }

  @SubscribeMessage('ping')
  handlePing(@ConnectedSocket() client: Socket) {
    client.emit('pong', { time: new Date().toISOString() });
  }

  notifyUser(userId: string, event: string, payload: any) {
    this.server.to(`user:${userId}`).emit(event, payload);
  }

  notifyAll(event: string, payload: any) {
    this.server.emit(event, payload);
  }

  broadcastAssignmentChange(assignmentId: string, status: string, affectedUserIds: string[]) {
    for (const userId of affectedUserIds) {
      this.notifyUser(userId, 'assignment:changed', { assignmentId, status });
    }
    this.notifyAll('board:refresh', { assignmentId, status });
  }
}
