import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { BookingService } from './booking.service';
import {
  BatchUpdateBookingsDto,
  CollectBookingPaymentDto,
  ConfirmBookingPaymentDto,
  CreateBookingDto,
  CreatePrivateGroupDto,
  CreateWebsiteBookingDto,
  GuestBookingAccessDto,
  QueryBookingDto,
  UpdateBookingDto,
  UpdateCancellationWindowDto,
  WebsiteQuoteDto,
} from './dto/booking.dto';
import { TourType } from '@prisma/client';
import {
  Permissions,
  AnyPermissions,
} from '@/common/decorators/permissions.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import type { AuthenticatedUser } from '@/common/interfaces/authenticated-user.interface';

@Controller('bookings')
export class BookingController {
  constructor(private readonly bookingService: BookingService) {}

  @Get()
  @Permissions('booking.read')
  findAll(
    @Query() query: QueryBookingDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.bookingService.findAll(query, actor);
  }

  /**
   * Preview the next booking ref so the "Add Booking" form can pre-fill the
   * Booking Ref field. Must be declared BEFORE `:id` — otherwise the param
   * would swallow this string.
   */
  /** Public website quote. Amount is recalculated again on create. */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Post('website/quote')
  quoteWebsite(@Body() dto: WebsiteQuoteDto) {
    return this.bookingService.websiteQuote(dto);
  }

  /**
   * Public website booking. Signed-in users may pay later; anonymous guests
   * may only book with PayPal and receive a secure guest access token.
   */
  @Public()
  @Throttle({ default: { limit: 8, ttl: 60000 } })
  @Post('website')
  createWebsite(
    @Body() dto: CreateWebsiteBookingDto,
    @CurrentUser() actor?: AuthenticatedUser,
  ) {
    return this.bookingService.createWebsite(dto, actor);
  }

  /** Guest booking access by secure token (no account required). */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Post('guest/access')
  guestAccess(@Body() dto: GuestBookingAccessDto) {
    return this.bookingService.findGuestBooking(dto.token);
  }

  @Post(':id/payment/collect')
  collectPayment(
    @Param('id') id: string,
    @Body() dto: CollectBookingPaymentDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.bookingService.collectBookingPayment(id, dto, actor);
  }

  @Post(':id/payment/confirm')
  confirmPayment(
    @Param('id') id: string,
    @Body() dto: ConfirmBookingPaymentDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.bookingService.confirmBookingPayment(id, dto, actor);
  }

  @Post(':id/resend-confirmation')
  @Permissions('booking.update')
  resendConfirmation(
    @Param('id') id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.bookingService.resendBookingConfirmation(id, actor);
  }

  @Post(':id/late-accepted-mail')
  @Permissions('booking.update')
  sendLateAcceptedMail(
    @Param('id') id: string,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.bookingService.sendLateAcceptedMail(id, actor);
  }

  @Get('next-ref')
  @Permissions('booking.create')
  nextRef(@Query('tourType') tourType?: string) {
    const type =
      tourType === 'PRIVATE_TOUR'
        ? TourType.PRIVATE_TOUR
        : tourType === 'GROUP_TOUR'
          ? TourType.GROUP_TOUR
          : undefined;
    return this.bookingService.previewBookingRef(type);
  }

  @Post(':id/private-group')
  @Permissions('booking.create')
  createPrivateGroup(
    @Param('id') id: string,
    @Body() dto: CreatePrivateGroupDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.bookingService.createPrivateGroup(id, dto, actor);
  }

  @Get('cancellation-window')
  @Permissions('booking.read')
  getCancellationWindow() {
    return this.bookingService
      .getCancellationWindowHours()
      .then((hours) => ({ hours }));
  }

  /**
   * The signed-in customer's own bookings (public "My bookings" page).
   * Ownership-checked in the service; no booking.read permission is needed.
   */
  @Get('mine')
  findMine(@CurrentUser() actor: AuthenticatedUser) {
    return this.bookingService.findMine(actor);
  }

  @Put('cancellation-window')
  @Permissions('booking.update')
  updateCancellationWindow(
    @Body() dto: UpdateCancellationWindowDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.bookingService.updateCancellationWindow(dto.hours, actor.id);
  }

  @Get(':id')
  @Permissions('booking.read')
  findOne(@Param('id') id: string) {
    return this.bookingService.findOne(id);
  }

  @Post()
  @Permissions('booking.create')
  create(
    @Body() dto: CreateBookingDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.bookingService.create(dto, actor);
  }

  @Put('batch')
  @AnyPermissions('booking.update', 'booking.note.update')
  updateBatch(
    @Body() dto: BatchUpdateBookingsDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.bookingService.updateBatch(dto.items, actor);
  }

  @Put(':id')
  @Permissions('booking.update')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateBookingDto,
    @CurrentUser() actor: AuthenticatedUser,
  ) {
    return this.bookingService.update(id, dto, actor);
  }

  @Delete(':id')
  @Permissions('booking.delete')
  remove(@Param('id') id: string, @CurrentUser() actor: AuthenticatedUser) {
    return this.bookingService.remove(id, actor);
  }
}
