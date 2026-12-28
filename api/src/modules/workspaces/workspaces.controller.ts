import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { WorkspacesService } from './workspaces.service';
import { MembersService } from '../users/members.service';
import { UpdateWorkspaceDto, InviteMemberDto } from './dto';
import { UploadedImageFile } from '../uploads/image-upload';
import { Capability, CurrentUser, CurrentUserData, RequireCapability, canSeeCompany } from '../../common';

@ApiTags('Workspaces')
@Controller('workspace')
export class WorkspacesController {
  constructor(
    private workspacesService: WorkspacesService,
    private members: MembersService,
  ) {}

  @Get()
  @RequireCapability(Capability.VIEW)
  async findOne(@CurrentUser() user: CurrentUserData) {
    const workspace = await this.workspacesService.findOne(user.workspaceId);
    if (canSeeCompany(user)) return workspace;
    return { ...workspace, monnifyReservedAccountNumber: null, monnifyReservedAccountName: null, monnifyReservedAccountBank: null };
  }

  @Patch()
  @RequireCapability(Capability.ADMIN)
  update(@CurrentUser() user: CurrentUserData, @Body() dto: UpdateWorkspaceDto) {
    return this.workspacesService.update(user.workspaceId, user, dto);
  }

  /** multipart/form-data, field "file", image ≤ 2 MB. */
  @Post('logo')
  @RequireCapability(Capability.ADMIN)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  uploadLogo(@CurrentUser() user: CurrentUserData, @UploadedFile() file: UploadedImageFile, @Query('variant') variant?: string) {
    return this.workspacesService.uploadLogo(user.workspaceId, user, file, variant === 'dark' ? 'dark' : 'light');
  }

  /** Legacy alias of POST /users/invite. */
  @Post('members')
  @RequireCapability(Capability.ADMIN)
  inviteMember(@CurrentUser() user: CurrentUserData, @Body() dto: InviteMemberDto) {
    return this.members.invite(user.workspaceId, user, { name: dto.name ?? '', email: dto.email, role: dto.role });
  }

  /** Legacy alias of DELETE /users/:userId. */
  @Delete('members/:userId')
  @RequireCapability(Capability.ADMIN)
  removeMember(@CurrentUser() user: CurrentUserData, @Param('userId') userId: string) {
    return this.members.remove(user.workspaceId, user, userId);
  }
}
