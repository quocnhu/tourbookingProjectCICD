import { IsEnum, IsOptional, IsString } from 'class-validator';
import { ProviderAssignmentMode, TransportRequestStatus } from '@prisma/client';

export class SendTransportRequestDto {
  @IsOptional()
  @IsString()
  providerId?: string;

  @IsOptional()
  @IsString()
  note?: string;

  @IsOptional()
  @IsString()
  deadline?: string;
}

export class CancelTransportRequestDto {
  @IsOptional()
  @IsString()
  note?: string;
}

export class AssignTransportRequestDto {
  @IsString()
  driverId: string;

  @IsString()
  vehicleId: string;

  @IsOptional()
  @IsString()
  note?: string;
}

export class DeclineTransportRequestDto {
  @IsString()
  reason: string;
}

export class UpdateProviderAssignmentModeDto {
  @IsOptional()
  @IsString()
  providerId?: string;

  @IsEnum(ProviderAssignmentMode)
  assignmentMode: ProviderAssignmentMode;
}

export class QueryTransportRequestDto {
  @IsOptional()
  @IsEnum(TransportRequestStatus)
  status?: TransportRequestStatus;

  @IsOptional()
  @IsString()
  providerId?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  from?: string;

  @IsOptional()
  @IsString()
  to?: string;
}
