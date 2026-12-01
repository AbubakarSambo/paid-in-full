import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { paginate, PaginationDto } from '../../common';
import { CreateClientErrorDto } from './dto/create-client-error.dto';
import { toClientErrorRecord } from './client-error-record';

@Injectable()
export class ClientErrorsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateClientErrorDto, userAgent?: string) {
    await this.prisma.clientError.create({ data: toClientErrorRecord(dto, userAgent) });
    return { recorded: true };
  }

  async list(query: PaginationDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const [data, total] = await Promise.all([
      this.prisma.clientError.findMany({
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.clientError.count(),
    ]);

    return paginate(data, total, page, limit);
  }
}
