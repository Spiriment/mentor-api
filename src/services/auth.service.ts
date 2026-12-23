import {
  AppError,
  AuthenticatedRequest,
  Logger,
  RedisClient,
  TokenResponse,
  EncryptionServiceImpl,
  JwtService,
  AppDataSource,
  Config,
  UserPayload,
  USER_ROLE,
} from '@/common';
import { ACCOUNT_STATUS } from '@/common/constants/options';
import { calcAge, MIN_USER_AGE } from '@/common/constants/userAge';
import bcrypt from 'bcryptjs';
import { addMinutes } from 'date-fns';
import {
  RegisterDTO,
  LoginDTO,
  SendVerificationDTO,
  VerifyEmailDTO,
  UpdateBasicInfoDTO,
  UpdateAddressDTO,
  UpdateSettingsDTO,
  UpdateAvatarDTO,
  ResetPasswordDTO,
  EmailRegistrationDTO,
  VerifyOtpDTO,
  UpdateProfileDTO,
  SelectRoleDTO,
  GoogleSignInDTO,
  AppleSignInDTO,
} from '../validation/auth.validation';
import { EmailService } from '@/core/email.service';
import { RoleEnum } from '@/common/auth/rbac';
import { User, PasswordReset, RefreshToken, MenteeProfile, MentorProfile } from '@/database/entities';
import { UserRepository } from '@/repository/user.repository';
import { generateOTP } from '@/common/helpers/auth';
import { FileUploadService } from '@/core/fileUpload.service';
import { StatusCodes } from 'http-status-codes';
import { OAuth2Client } from 'google-auth-library';
import appleSigninAuth from 'apple-signin-auth';
import { randomInt } from 'crypto';
import { scrubDeletedAccountData, selfDeletedEmail } from './accountScrub';

import {
  DEFAULT_STAY_LOGGED_IN,
  StayLoggedIn,
  isStayLoggedIn,
  refreshLifetimeSeconds,
} from '@/common/sessionLength';
/** How long an emailed sign-in code works */
const OTP_VALID_MINUTES = 10;
/** A resend keeps the current code if it still has this long left (else a fresh one) */
const OTP_REUSE_MIN_REMAINING_MS = 2 * 60 * 1000;
/** Requests closer together than this don't send another email */
const OTP_RESEND_MIN_INTERVAL_MS = 20 * 1000;

export class AuthService {
  private logger: Logger;
  private jwt: JwtService;
  private encryptService: EncryptionServiceImpl;
  private emailService: EmailService;
  private redis: RedisClient | null;
  private UserRepository: UserRepository;
  private fileUploadService: FileUploadService;

  constructor(
    jwt: JwtService,
    encryptService: EncryptionServiceImpl,
    emailService: EmailService,
    redis: RedisClient | null,
    UserRepository: UserRepository
  ) {
    this.jwt = jwt;
    this.encryptService = encryptService;
    this.emailService = emailService;
    this.logger = new Logger({
      level: process.env.LOG_LEVEL as any,
      service: 'auth-service',
    });
    this.UserRepository = UserRepository;
    this.fileUploadService = new FileUploadService();
  }

  /**
   * Access + refresh token. A fresh login starts a session now with the default
   * "stay logged in" choice; a refresh passes the session's choice and start time on.
   */
  private generateTokens(
    User: User,
    session: { stay: StayLoggedIn; authAt: number } = {
      stay: DEFAULT_STAY_LOGGED_IN,
      authAt: Math.floor(Date.now() / 1000),
    },
  ): TokenResponse {
    const payload: UserPayload = {
      userId: User.id,
      email: User.email,
      accountStatus: User.accountStatus as any,
    };
    const now = Math.floor(Date.now() / 1000);
    const lifetime = refreshLifetimeSeconds(session.stay, session.authAt, now);
    if (lifetime === null) {
      throw new AppError('Your login has ended. Please log in again.', 401, 'SESSION_ENDED');
    }

    // The access token never outlives the session ("1 day" really means 1 day)
    const accessToken = this.jwt.sign(payload, lifetime);
    const refreshToken = this.jwt.signUserRefresh(
      { ...payload, stay: session.stay, authAt: session.authAt },
      lifetime,
    );

    return { accessToken, refreshToken };
  }

  /** Block sign-in and token refresh for suspended / deleted / blocked accounts. */
  private assertCanSignIn(user: {
    isActive: boolean;
    accountStatus?: string | null;
  }): void {
    if (!user.isActive) {
      throw new AppError('Account is inactive', 401);
    }
    if (
      user.accountStatus === ACCOUNT_STATUS.SUSPENDED ||
      user.accountStatus === ACCOUNT_STATUS.DELETED ||
      user.accountStatus === ACCOUNT_STATUS.BLOCKED
    ) {
      throw new AppError('Account is not available', 401);
    }
  }

  private generateEmailVerificationToken(): string {
    return randomInt(100000, 1000000).toString();
  }

  register = async (data: RegisterDTO): Promise<any> => {
    const existingUser = await this.UserRepository.findOne({
      where: { email: data.email },
      select: {
        id: true,
        email: true,
        password: true,
        isEmailVerified: true,
      },
    });

    if (existingUser) {
      if (existingUser.isEmailVerified) {
        throw new AppError('Email already registered and verified', 409);
      } else {
        await this.sendVerificationEmail(data.email, 'User');
        return {
          message:
            'Verification email sent. Please check your email to complete registration.',
        };
      }
    }

    const passwordHash = await this.encryptService.hash(data.password);
    const verificationToken = this.generateEmailVerificationToken();
    const tokenExpiry = addMinutes(new Date(), 10);

    const User = this.UserRepository.create({
      email: data.email,
      password: passwordHash,
      otpToken: verificationToken,
      otpTokenExpiry: tokenExpiry,
    });

    const savedUser = await this.UserRepository.save(User);

    await this.UserRepository.save(savedUser);

    await this.sendVerificationEmail(data.email, 'User');

    this.logger.info('User registered successfully, verification email sent', {
      email: data.email,
    });

    const tokens = this.generateTokens(User);
    return {
      ...tokens,
      accountStatus: savedUser.accountStatus,
    };
  };

  private async sendVerificationEmail(
    email: string,
    firstName: string
  ): Promise<void> {
    const User = await this.UserRepository.findOne({
      where: { email },
      select: {
        id: true,
        otpToken: true,
        otpTokenExpiry: true,
      },
    });

    if (!User) {
      throw new AppError('User not found', 404);
    }

    if (
      !User.otpToken ||
      !User.otpTokenExpiry ||
      User.otpTokenExpiry < new Date()
    ) {
      const verificationToken = this.generateEmailVerificationToken();
      const tokenExpiry = addMinutes(new Date(), 10);

      await this.UserRepository.update(User.id, {
        otpToken: verificationToken,
        otpTokenExpiry: tokenExpiry,
      });

      User.otpToken = verificationToken;
    }

    try {
      await this.emailService.sendEmailVerificationEmail(
        email,
        firstName,
        User.otpToken!,
        false
      );
    } catch (error) {
      this.logger.error('Failed to send verification email', error as Error, {
        email,
      });
      throw new AppError('Failed to send verification email. Please try again.', 502);
    }

    this.logger.info('Verification email sent', { email });
  }

  resendVerificationEmail = async (
    data: SendVerificationDTO
  ): Promise<void> => {
    const User = await this.UserRepository.findOne({
      where: { email: data.email },
      select: {
        id: true,
        firstName: true,
        isEmailVerified: true,
      },
    });

    if (!User) {
      this.logger.warn('Resend verification attempt for non-existent email', {
        email: data.email,
      });
      return;
    }

    if (User.isEmailVerified) {
      this.logger.warn(
        'Resend verification attempt for already verified email',
        {
          email: data.email,
        }
      );
      throw new AppError('Email already verified', 400);
    }

    await this.sendVerificationEmail(data.email, User.firstName || '');
  };

  verifyEmail = async (data: VerifyEmailDTO): Promise<TokenResponse> => {
    const User = await this.UserRepository.findOne({
      where: { email: data.email },
      select: {
        id: true,
        email: true,
        otpToken: true,
        otpTokenExpiry: true,
        isEmailVerified: true,
      },
    });

    if (!User) {
      throw new AppError('Invalid verification request', 400);
    }

    if (User.isEmailVerified) {
      throw new AppError('Email is already verified', 400);
    }

    if (!User.otpToken || !User.otpTokenExpiry) {
      throw new AppError('No verification token found', 400);
    }

    if (User.otpTokenExpiry < new Date()) {
      throw new AppError('Verification token has expired', 400);
    }

    if (User.otpToken !== data.token) {
      throw new AppError('Invalid verification token', 400);
    }

    await this.UserRepository.update(User.id, {
      isEmailVerified: true,
      emailVerifiedAt: new Date(),
    });

    await this.UserRepository.update(User.id, {
      otpToken: null as any,
      otpTokenExpiry: null as any,
    });

    this.logger.info('Email verified successfully', { email: data.email });

    const tokens = this.generateTokens(User);
    return {
      ...tokens,
      isEmailVerified: User.isEmailVerified,
      accountStatus: User.accountStatus,
    };
  };

  login = async (data: LoginDTO): Promise<TokenResponse> => {
    const User = await this.UserRepository.findOne({
      where: { email: data.email },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        password: true,
        isActive: true,
        accountStatus: true,
        isEmailVerified: true,
        isOnboardingComplete: true,
        otpToken: true,
        otpTokenExpiry: true,
      },
    });

    if (!User) {
      this.logger.warn('Login attempt with non-existent email', {
        email: data.email,
      });
      throw new AppError('Invalid email or password', 401);
    }

    this.assertCanSignIn(User);

    const isValidPassword = await bcrypt.compare(
      data.password,
      User.password || ''
    );

    if (!isValidPassword) {
      this.logger.warn('Login attempt with invalid password', {
        email: data.email,
      });
      throw new AppError('Invalid email or password', 401);
    }

    if (!User.isEmailVerified) {
      this.logger.warn('Login attempt for unverified email', {
        email: data.email,
      });

      if (User.otpToken) {
        if (User.otpTokenExpiry && User.otpTokenExpiry < new Date()) {
          await this.sendVerificationEmail(data.email, User.firstName || '');
        } else {
          throw new AppError(
            'Please verify your email before logging in, Verification token has been sent to your email',
            401
          );
        }
      } else {
        await this.sendVerificationEmail(data.email, User.firstName || '');
        throw new AppError(
          'Please verify your email before logging in, Verification token has been sent to your email',
          401
        );
      }
    }

    this.logger.info('User logged in successfully', {
      email: data.email,
    });
    const tokens = this.generateTokens(User);
    return {
      ...tokens,
      user: {
        id: User.id,
        email: User.email,
        firstName: User.firstName || '',
        lastName: User.lastName || '',
        role: User.role || '',
        isVerified: User.isEmailVerified || false,
        isOnboardingComplete: User.isOnboardingComplete || false,
      },
      token: tokens.accessToken, // Add token alias for frontend compatibility
    };
  };

  updateBasicInfo = async (userId: string, data: UpdateBasicInfoDTO) => {
    const User = await this.UserRepository.findOne({
      where: { id: userId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
      },
    });

    if (!User) {
      throw new AppError('User not found', 404);
    }

    const updateData: Partial<User> = {};

    if (data.firstName !== undefined) updateData.firstName = data.firstName;
    if (data.lastName !== undefined) updateData.lastName = data.lastName;
    if (data.middleName !== undefined) updateData.middleName = data.middleName;

    if (data.gender !== undefined) updateData.gender = data.gender;

    await this.UserRepository.update(userId, updateData);

    this.logger.info('User basic info updated', {
      userId,
      updatedFields: Object.keys(updateData),
    });

    return {
      message: 'Basic information updated successfully',
    };
  };

  updateAddress = async (userId: string, data: UpdateAddressDTO) => {
    const User = await this.UserRepository.findOne({
      where: { id: userId },
    });

    if (!User) {
      throw new AppError('User not found', 404);
    }

    const updateData: Partial<User> = {};

    if (data.address !== undefined) updateData.address = data.address;

    await this.UserRepository.update(userId, updateData);

    this.logger.info('User address updated', {
      userId,
      updatedFields: Object.keys(updateData),
    });

    return { message: 'Address updated successfully' };
  };

  getProfile = async (userId: string) => {
    const User = await this.UserRepository.findOne({
      where: { id: userId },
    });

    if (!User) {
      throw new AppError('User not found', 404);
    }

    // Enrich with profile image (+ mentor feedback when applicable)
    let profileImage;
    let needsMoreInfoMessage: string | null | undefined;
    try {
      if (User.role === USER_ROLE.MENTEE) {
        const profile = await AppDataSource.getRepository(MenteeProfile).findOne({
          where: { userId: User.id },
          select: ['profileImage'],
        });
        profileImage = profile?.profileImage;
      } else if (User.role === USER_ROLE.MENTOR) {
        const profile = await AppDataSource.getRepository(MentorProfile).findOne({
          where: { userId: User.id },
          select: ['profileImage', 'needsMoreInfoMessage'],
        });
        profileImage = profile?.profileImage;
        needsMoreInfoMessage = profile?.needsMoreInfoMessage ?? null;
      }
    } catch (error) {
      this.logger.warn('Error fetching profile image for user profile', { userId, error });
    }

    return {
      ...User,
      profileImage,
      ...(User.role === USER_ROLE.MENTOR ? { needsMoreInfoMessage } : {}),
    };
  };

  /**
   * New tokens from a refresh token. `stayLoggedIn` is the phone's current setting (newer apps
   * send it; a different one from the token's restarts the clock); otherwise the token's choice is kept. Older untyped refresh tokens
   * start a session now with the default, which moves everyone onto long-lived sessions.
   */
  refreshToken = async (refreshToken: string, stayLoggedIn?: StayLoggedIn): Promise<TokenResponse> => {
    const decoded = this.jwt.verifyUserRefresh(refreshToken);
    const stored = isStayLoggedIn(decoded.stay) ? decoded.stay : undefined;
    const stay: StayLoggedIn = stayLoggedIn ?? stored ?? DEFAULT_STAY_LOGGED_IN;
    // A changed choice counts from now, so picking "1 day" after a week doesn't log out on the spot
    const changed = stayLoggedIn !== undefined && stayLoggedIn !== stored;
    const authAt = changed
      ? Math.floor(Date.now() / 1000)
      : typeof decoded.authAt === 'number' && decoded.authAt > 0
        ? decoded.authAt
        : decoded.iat;

    const User = await this.UserRepository.findOne({
      where: { id: decoded.userId },
    });

    if (!User) {
      this.logger.warn('Token refresh attempt for non-existent User', {
        userId: decoded.userId,
      });
      throw new AppError('User not found', 401);
    }

    this.assertCanSignIn(User);

    this.logger.info('Token refreshed successfully', { userId: User.id, stay });
    return this.generateTokens(User, { stay, authAt });
  };

  logout = async (refreshToken: string): Promise<void> => {
    const decoded = this.jwt.verifyUserRefresh(refreshToken);

    const refreshTokenRepository = AppDataSource.getRepository(RefreshToken);
    await refreshTokenRepository.delete({
      userId: decoded.userId,
      token: refreshToken,
    });

    this.logger.info('User logged out successfully', {
      userId: decoded.userId,
    });
  };

  forgotPassword = async (email: string): Promise<void> => {
    const User = await this.UserRepository.findOne({
      where: { email },
    });

    if (!User) {
      this.logger.warn('Forgot password attempt for non-existent email', {
        email,
      });
      return;
    }

    const token = generateOTP().toString();
    const expiresAt = addMinutes(new Date(), 15);

    const passwordResetRepository = AppDataSource.getRepository(PasswordReset);
    const passwordReset = passwordResetRepository.create({
      token,
      userId: User.id,
      expiresAt,
    });

    await passwordResetRepository.save(passwordReset);
    await this.emailService.sendPasswordResetEmail(
      email,
      User.firstName || '',
      token
    );

    this.logger.info('Password reset email sent', { email, token });
  };

  resetPassword = async ({
    token,
    password,
    email,
  }: ResetPasswordDTO): Promise<void> => {
    const passwordResetRepository = AppDataSource.getRepository(PasswordReset);

    const User = await this.UserRepository.findOne({
      where: { email },
    });

    if (!User) {
      throw new AppError('User not found', 404);
    }

    const passwordReset = await passwordResetRepository.findOne({
      where: { token, used: false, userId: User.id },
    });

    if (!passwordReset) {
      throw new AppError('Invalid or expired reset token', 400);
    }

    if (passwordReset.expiresAt < new Date()) {
      throw new AppError('Reset token has expired', 400);
    }

    const passwordHash = await this.encryptService.hash(password);

    await this.UserRepository.update(passwordReset.userId, {
      password: passwordHash,
    });
    await passwordResetRepository.update(passwordReset.id, { used: true });

    this.logger.info('Password reset successful', {
      userId: passwordReset.userId,
    });
  };

  verifyResetOtp = async ({
    token,
    email,
  }: ResetPasswordDTO): Promise<string> => {
    const passwordResetRepository = AppDataSource.getRepository(PasswordReset);

    const User = await this.UserRepository.findOne({
      where: { email },
    });

    if (!User) {
      throw new AppError('User not found', 404);
    }

    const passwordReset = await passwordResetRepository.findOne({
      where: { token, used: false, userId: User.id },
    });

    if (!passwordReset) {
      throw new AppError('Invalid or expired reset token', 400);
    }

    return 'Password reset token is valid';
  };

  // Mentor App specific methods
  emailRegistration = async (data: EmailRegistrationDTO): Promise<any> => {
    const existingUser = await this.UserRepository.findOne({
      where: { email: data.email },
      select: {
        id: true,
        email: true,
        firstName: true,
        isEmailVerified: true,
        otpToken: true,
        otpTokenExpiry: true,
      },
    });

    // Asking again ("Resend code") keeps a code that is still valid, so an email that
    // arrives late still works instead of being replaced by a newer code
    const now = new Date();
    const stillValid =
      !!existingUser?.otpToken &&
      !!existingUser.otpTokenExpiry &&
      existingUser.otpTokenExpiry.getTime() - now.getTime() > OTP_REUSE_MIN_REMAINING_MS;
    const verificationToken = stillValid
      ? existingUser!.otpToken!
      : this.generateEmailVerificationToken();
    const tokenExpiry = addMinutes(now, OTP_VALID_MINUTES);
    const isLogin = !!existingUser?.isEmailVerified;
    // Same code asked for again within seconds (double tap): the email is already on its
    // way, and shared hosting caps emails per hour
    const lastSentAt = existingUser?.otpTokenExpiry
      ? existingUser.otpTokenExpiry.getTime() - OTP_VALID_MINUTES * 60000
      : 0;
    if (stillValid && now.getTime() - lastSentAt < OTP_RESEND_MIN_INTERVAL_MS) {
      return {
        message: 'Verification code sent to your email',
        isExistingUser: isLogin,
        isEmailVerified: isLogin,
      };
    }

    if (existingUser) {
      await this.UserRepository.update(existingUser.id, {
        otpToken: verificationToken,
        otpTokenExpiry: tokenExpiry,
      });
    } else {
      const User = this.UserRepository.create({
        email: data.email,
        otpToken: verificationToken,
        otpTokenExpiry: tokenExpiry,
        isEmailVerified: false,
        timezone: 'UTC', // Explicitly set timezone to avoid database issues
      });
      await this.UserRepository.save(User);
    }

    // Sent in the background so the app gets an answer right away; the email service
    // retries transient SMTP failures itself
    this.emailService
      .sendEmailVerificationEmail(
        data.email,
        existingUser?.firstName || 'User',
        verificationToken,
        isLogin
      )
      .then(() => {
        this.logger.info(isLogin ? 'Login OTP sent' : 'Registration OTP sent', {
          email: data.email,
          reusedCode: stillValid,
        });
      })
      .catch((emailError: any) => {
        const errorObj = emailError instanceof Error ? emailError : new Error(String(emailError));
        this.logger.error('Failed to send OTP email', errorObj, {
          email: data.email,
          isLogin,
          errorCode: emailError?.code,
          responseCode: emailError?.responseCode,
        });
      });

    return {
      message: 'Verification code sent to your email',
      isExistingUser: isLogin,
      isEmailVerified: isLogin,
    };
  };

  verifyOtp = async (data: VerifyOtpDTO): Promise<any> => {
    const User = await this.UserRepository.findOne({
      where: { email: data.email },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        isEmailVerified: true,
        isOnboardingComplete: true,
        otpToken: true,
        otpTokenExpiry: true,
        emailVerifiedAt: true,
      },
    });

    if (!User) {
      throw new AppError('Invalid verification request', 400);
    }

    if (!User.otpToken || !User.otpTokenExpiry) {
      throw new AppError('No verification token found', 400);
    }

    if (User.otpTokenExpiry < new Date()) {
      throw new AppError('Verification token has expired', 400);
    }

    if (User.otpToken !== data.otp.toString()) {
      throw new AppError('Invalid verification code', 400);
    }

    const isExistingVerifiedUser = User.isEmailVerified;

    // If user is already verified, this is a login - just clear OTP
    // If user is not verified, this is registration - mark as verified
    if (isExistingVerifiedUser) {
      // Login flow - just clear OTP
      await this.UserRepository.update(User.id, {
        otpToken: null as any,
        otpTokenExpiry: null as any,
      });
      this.logger.info('Login OTP verified successfully', { email: data.email });
    } else {
      // Registration flow - mark email as verified and clear OTP
      await this.UserRepository.update(User.id, {
        isEmailVerified: true,
        emailVerifiedAt: new Date(),
        otpToken: null as any,
        otpTokenExpiry: null as any,
      });
      this.logger.info('Registration OTP verified successfully', { email: data.email });
    }

    // Check profile table for onboarding completion status (in case User table is not updated)
    let isOnboardingComplete = User.isOnboardingComplete || false;
    if (User.role && !isOnboardingComplete) {
      try {
        if (User.role === 'mentee') {
          const MenteeProfile = await this.UserRepository.manager.getRepository('MenteeProfile').findOne({
            where: { userId: User.id },
            select: ['isOnboardingComplete'],
          });
          if (MenteeProfile?.isOnboardingComplete) {
            isOnboardingComplete = true;
            await this.UserRepository.update(User.id, { isOnboardingComplete: true });
          }
        } else if (User.role === 'mentor') {
          const MentorProfile = await this.UserRepository.manager.getRepository('MentorProfile').findOne({
            where: { userId: User.id },
            select: ['isOnboardingComplete'],
          });
          if (MentorProfile?.isOnboardingComplete) {
            isOnboardingComplete = true;
            await this.UserRepository.update(User.id, { isOnboardingComplete: true });
          }
        }
      } catch (profileError) {
        this.logger.warn('Error checking profile onboarding status', { error: profileError });
        // Continue with User table value if profile check fails
      }
    }

    // Generate and return tokens
    const tokens = this.generateTokens(User);
    
    this.logger.info('🔍 DIAGNOSTIC: verifyOtp state check', {
      email: User.email,
      userId: User.id,
      role: User.role,
      userTableOnboarding: User.isOnboardingComplete,
      finalOnboardingStatus: isOnboardingComplete,
      profileCheckRun: !!User.role && !User.isOnboardingComplete
    });
    
    // Return user data for existing users (login flow) so frontend knows role and onboarding status
    const response: any = {
      ...tokens,
      message: isExistingVerifiedUser 
        ? 'Login successful' 
        : 'Email verified successfully',
      isExistingUser: isExistingVerifiedUser,
    };
    
    // Include user data if user exists, so frontend knows role and onboarding status
    if (User) {
      response.user = {
        id: User.id,
        email: User.email,
        firstName: User.firstName || '',
        lastName: User.lastName || '',
        role: User.role || '',
        isVerified: User.isEmailVerified || false,
        isOnboardingComplete: isOnboardingComplete,
        mentorApprovalStatus: User.mentorApprovalStatus,
      };
    }
    
    return response;
  };

  updateUserProfile = async (data: UpdateProfileDTO): Promise<any> => {
    const User = await this.UserRepository.findOne({
      where: { email: data.email },
      select: {
        id: true,
        email: true,
        isEmailVerified: true,
      },
    });

    if (!User) {
      throw new AppError('User not found', 404);
    }

    if (!User.isEmailVerified) {
      throw new AppError('Email not verified', 400);
    }

    // Parse birthday string to Date
    const birthday = new Date(data.birthday);
    if (calcAge(birthday) < MIN_USER_AGE) {
      throw new AppError(
        `You must be at least ${MIN_USER_AGE} years old to use Spiriment`,
        400,
      );
    }

    await this.UserRepository.update(User.id, {
      firstName: data.firstName,
      lastName: data.lastName,
      gender: data.gender,
      country: data.country,
      countryCode: data.countryCode,
      birthday: birthday,
      timezone: data.timezone || User.timezone || 'UTC',
    });

    this.logger.info('User profile updated', { email: data.email });

    return {
      message: 'Profile updated successfully',
    };
  };

  selectRole = async (data: SelectRoleDTO): Promise<any> => {
    const User = await this.UserRepository.findOne({
      where: { email: data.email },
      select: {
        id: true,
        email: true,
        isEmailVerified: true,
        firstName: true,
        lastName: true,
      },
    });

    if (!User) {
      throw new AppError('User not found', 404);
    }

    if (!User.isEmailVerified) {
      throw new AppError('Email not verified', 400);
    }

    // Update user role - do NOT mark onboarding as complete yet
    // Onboarding will be marked complete after role-specific onboarding is finished
    await this.UserRepository.update(User.id, {
      role: data.role,
      isOnboardingComplete: false, // Keep false until role-specific onboarding is complete
    });

    // Get updated user for token generation
    const updatedUser = await this.UserRepository.findOne({
      where: { id: User.id },
    });

    if (!updatedUser) {
      throw new AppError('User not found after update', 500);
    }

    this.logger.info('Role selected successfully', {
      email: data.email,
      role: data.role,
    });

    const tokens = this.generateTokens(updatedUser);
    return {
      ...tokens,
      user: {
        id: updatedUser.id,
        email: updatedUser.email,
        firstName: updatedUser.firstName,
        lastName: updatedUser.lastName,
        role: updatedUser.role,
        isVerified: updatedUser.isEmailVerified,
        isOnboardingComplete: updatedUser.isOnboardingComplete,
      },
    };
  };

  /**
   * Send login OTP
   * Checks if user exists, then sends OTP for login
   */
  sendLoginOtp = async (data: { email: string }): Promise<any> => {
    // Check if user exists
    const existingUser = await this.UserRepository.findOne({
      where: { email: data.email },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        isActive: true,
        isEmailVerified: true,
        otpToken: true,
        otpTokenExpiry: true,
      },
    });

    if (!existingUser) {
      throw new AppError(
        'No account found with this email address. Please sign up first.',
        StatusCodes.NOT_FOUND
      );
    }

    if (!existingUser.isActive) {
      throw new AppError('Account is inactive', StatusCodes.FORBIDDEN);
    }

    if (!existingUser.isEmailVerified) {
      throw new AppError(
        'Email not verified. Please verify your email first.',
        StatusCodes.BAD_REQUEST
      );
    }

    // Generate OTP
    const verificationToken = this.generateEmailVerificationToken();
    const tokenExpiry = addMinutes(new Date(), 10);

    // Save OTP to user
    await this.UserRepository.update(existingUser.id, {
      otpToken: verificationToken,
      otpTokenExpiry: tokenExpiry,
    });

    // Send OTP email (with isLogin = true)
    await this.emailService.sendEmailVerificationEmail(
      data.email,
      existingUser.firstName || 'User',
      verificationToken,
      true // isLogin = true
    );

    this.logger.info('Login OTP sent successfully', { email: data.email });

    return {
      success: true,
      message: 'Verification code sent to your email. Please check your inbox.',
    };
  };

  /**
   * Verify login OTP and return tokens
   */
  verifyLoginOtp = async (data: {
    email: string;
    otp: string;
  }): Promise<TokenResponse> => {
    const User = await this.UserRepository.findOne({
      where: { email: data.email },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        isActive: true,
        accountStatus: true,
        isEmailVerified: true,
        isOnboardingComplete: true,
        otpToken: true,
        otpTokenExpiry: true,
      },
    });

    if (!User) {
      throw new AppError('User not found', StatusCodes.NOT_FOUND);
    }

    this.assertCanSignIn(User);

    if (!User.isEmailVerified) {
      throw new AppError('Email not verified', StatusCodes.BAD_REQUEST);
    }

    // Verify OTP
    if (!User.otpToken || !User.otpTokenExpiry) {
      throw new AppError(
        'No verification code found. Please request a new code.',
        StatusCodes.BAD_REQUEST
      );
    }

    if (User.otpTokenExpiry < new Date()) {
      throw new AppError(
        'Verification code has expired. Please request a new code.',
        StatusCodes.BAD_REQUEST
      );
    }

    if (User.otpToken !== data.otp) {
      throw new AppError('Invalid verification code', StatusCodes.UNAUTHORIZED);
    }

    // Clear OTP after successful verification
    await this.UserRepository.update(User.id, {
      otpToken: null as any,
      otpTokenExpiry: null as any,
    });

    this.logger.info('Login OTP verified successfully', { email: data.email });

    // Generate tokens
    const tokens = this.generateTokens(User);

    return {
      ...tokens,
      user: {
        id: User.id,
        email: User.email,
        firstName: User.firstName || '',
        lastName: User.lastName || '',
        role: User.role || '',
        isVerified: User.isEmailVerified || false,
        isOnboardingComplete: User.isOnboardingComplete || false,
      },
      token: tokens.accessToken,
    };
  };

  googleSignIn = async (data: GoogleSignInDTO): Promise<TokenResponse> => {
    try {
      // Initialize Google OAuth client
      const clientId = process.env.GOOGLE_CLIENT_ID;
      if (!clientId) {
        this.logger.error('GOOGLE_CLIENT_ID is not configured');
        throw new AppError('Google authentication is not configured', 500);
      }

      const client = new OAuth2Client(clientId);

      // Verify the ID token
      const ticket = await client.verifyIdToken({
        idToken: data.idToken,
        audience: clientId,
      });

      const payload = ticket.getPayload();
      if (!payload) {
        throw new AppError('Invalid Google token', 401);
      }

      // Extract user information from Google payload
      const googleId = payload.sub;
      const email = payload.email;
      const emailVerified = payload.email_verified || false;
      const firstName = payload.given_name || '';
      const lastName = payload.family_name || '';

      if (!email) {
        throw new AppError('Email not provided by Google', 400);
      }

      // 1. Try to find user by googleId first (most reliable)
      let user = await this.UserRepository.findOne({
        where: { googleId },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          isActive: true,
          accountStatus: true,
          isEmailVerified: true,
          isOnboardingComplete: true,
          mentorApprovalStatus: true,
        },
      });

      // 2. Fall back to email lookup (handles existing email/password accounts)
      if (!user) {
        user = await this.UserRepository.findOne({
          where: { email },
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            role: true,
            isActive: true,
            accountStatus: true,
            isEmailVerified: true,
            isOnboardingComplete: true,
            mentorApprovalStatus: true,
          },
        });
      }

      if (user) {
        this.assertCanSignIn(user);

        const updateData: any = { googleId }; // Always persist googleId

        if (emailVerified && !user.isEmailVerified) {
          updateData.isEmailVerified = true;
          updateData.emailVerifiedAt = new Date();
        }
        if (!user.firstName && firstName) updateData.firstName = firstName;
        if (!user.lastName && lastName) updateData.lastName = lastName;

        await this.UserRepository.update(user.id, updateData);

        this.logger.info('Existing user signed in via Google', {
          userId: user.id,
          email: user.email,
        });
      } else {
        // New user — create account (email already Google-verified, skip OTP)
        const newUser = this.UserRepository.create({
          email,
          firstName,
          lastName,
          googleId,
          isEmailVerified: emailVerified,
          emailVerifiedAt: emailVerified ? new Date() : undefined,
          isActive: true,
          // Random unusable password — user will always sign in via Google
          password: await bcrypt.hash(`google_${googleId}_${Date.now()}`, 10),
        });

        user = await this.UserRepository.save(newUser);
        this.logger.info('New user created via Google Sign-In', {
          userId: user.id,
          email: user.email,
        });
      }

      // Fetch the latest full user record for the response
      const fullUser = await this.UserRepository.findOne({
        where: { id: user.id },
      });

      if (!fullUser) {
        throw new AppError(
          'User not found after creation/update',
          StatusCodes.INTERNAL_SERVER_ERROR
        );
      }

      // Generate JWT tokens
      const tokens = this.generateTokens(fullUser);

      return {
        ...tokens,
        // isGoogleAuth tells the frontend to skip OTP/email-verification steps
        isGoogleAuth: true,
        user: {
          id: fullUser.id,
          email: fullUser.email,
          firstName: fullUser.firstName || '',
          lastName: fullUser.lastName || '',
          role: fullUser.role || '',
          isVerified: fullUser.isEmailVerified || false,
          isOnboardingComplete: fullUser.isOnboardingComplete || false,
          mentorApprovalStatus: fullUser.mentorApprovalStatus,
        },
        isEmailVerified: fullUser.isEmailVerified,
        accountStatus: fullUser.accountStatus,
      };
    } catch (error: any) {
      this.logger.error('Google Sign-In error', error);
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError(
        error.message || 'Google authentication failed',
        401
      );
    }
  };

  appleSignIn = async (data: AppleSignInDTO): Promise<TokenResponse> => {
    try {
      const appleIdTokenClaims = await appleSigninAuth.verifyIdToken(
        data.identityToken,
        {
          audience: process.env.APPLE_CLIENT_ID || 'com.spiriment.mentor',
          ignoreExpiration: false,
        }
      );

      const appleId = appleIdTokenClaims.sub;
      // Apple only provides email on first login
      const email = appleIdTokenClaims.email || data.email || null;
      const firstName = data.fullName?.givenName || '';
      const lastName = data.fullName?.familyName || '';

      if (!appleId) {
        throw new AppError('Invalid Apple token', 401);
      }

      // 1. Try to find user by appleId
      let user = await this.UserRepository.findOne({
        where: { appleId } as any,
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          isActive: true,
          accountStatus: true,
          isEmailVerified: true,
          isOnboardingComplete: true,
          mentorApprovalStatus: true,
        },
      });

      // 2. Fall back to email lookup (handles existing email/password accounts)
      if (!user && email) {
        user = await this.UserRepository.findOne({
          where: { email },
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            role: true,
            isActive: true,
            accountStatus: true,
            isEmailVerified: true,
            isOnboardingComplete: true,
            mentorApprovalStatus: true,
          },
        });
      }

      if (user) {
        this.assertCanSignIn(user);

        const updateData: any = { appleId };
        if (!user.isEmailVerified && email) {
          updateData.isEmailVerified = true;
          updateData.emailVerifiedAt = new Date();
        }
        if (!user.firstName && firstName) updateData.firstName = firstName;
        if (!user.lastName && lastName) updateData.lastName = lastName;

        await this.UserRepository.update(user.id, updateData);

        this.logger.info('Existing user signed in via Apple', {
          userId: user.id,
          email: user.email,
        });
      } else {
        if (!email) {
          throw new AppError(
            'Email is required for first-time Apple Sign-In. Please try again.',
            400
          );
        }

        const newUser = this.UserRepository.create({
          email: email!,
          firstName,
          lastName,
          googleId: undefined,
          isEmailVerified: true,
          emailVerifiedAt: new Date(),
          isActive: true,
          password: await bcrypt.hash(`apple_${appleId}_${Date.now()}`, 10),
        });
        (newUser as any).appleId = appleId;

        user = await this.UserRepository.save(newUser);
        this.logger.info('New user created via Apple Sign-In', {
          userId: user.id,
          email: user.email,
        });
      }

      const fullUser = await this.UserRepository.findOne({
        where: { id: user.id },
      });

      if (!fullUser) {
        throw new AppError('User not found after creation/update', StatusCodes.INTERNAL_SERVER_ERROR);
      }

      const tokens = this.generateTokens(fullUser);

      return {
        ...tokens,
        isGoogleAuth: false,
        user: {
          id: fullUser.id,
          email: fullUser.email,
          firstName: fullUser.firstName || '',
          lastName: fullUser.lastName || '',
          role: fullUser.role || '',
          isVerified: fullUser.isEmailVerified || false,
          isOnboardingComplete: fullUser.isOnboardingComplete || false,
          mentorApprovalStatus: fullUser.mentorApprovalStatus,
        },
        isEmailVerified: fullUser.isEmailVerified,
        accountStatus: fullUser.accountStatus,
      };
    } catch (error: any) {
      this.logger.error('Apple Sign-In error', error);
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError(
        error.message || 'Apple authentication failed',
        401
      );
    }
  };

  /**
   * Self-service account deletion (App Store / Play Store requirement).
   * Soft-deletes: keeps relational history, scrubs PII, blocks login, frees email.
   * Admin hard-delete remains available for a true wipe.
   */
  deleteMyAccount = async (userId: string): Promise<{ success: boolean }> => {
    const user = await this.UserRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new AppError('User not found', StatusCodes.NOT_FOUND);
    }

    try {
      await AppDataSource.getRepository(RefreshToken).delete({ userId });
    } catch {
      // ignore if refresh tokens unavailable
    }

    // Use update so select:false columns (googleId/appleId/password) are cleared too
    await this.UserRepository.update(userId, {
      accountStatus: ACCOUNT_STATUS.DELETED,
      isActive: false,
      email: selfDeletedEmail(userId),
      firstName: null as any,
      lastName: null as any,
      middleName: null as any,
      address: null as any,
      city: null as any,
      state: null as any,
      country: null as any,
      countryCode: null as any,
      birthday: null as any,
      pushToken: null,
      googleId: null as any,
      appleId: null as any,
      otpToken: null as any,
      otpTokenExpiry: null as any,
      password: null as any,
      stripeCustomerId: null,
      referralCode: null,
      marketingEmailsOptOut: true,
      pushNotificationsEnabled: false,
      notificationPreferences: [],
    });

    // Mentor/mentee profile photos, video, story, church and signature, and every phone
    await scrubDeletedAccountData(userId);

    this.logger.info('User self-deleted account', { userId });
    return { success: true };
  };
}
