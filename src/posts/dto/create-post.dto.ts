import { ApiProperty } from '@nestjs/swagger';

export class CreatePostDto {
  @ApiProperty({ example: 'Understanding B-Tree Indexes' })
  title: string;

  @ApiProperty({ example: 'understanding-b-tree-indexes' })
  slug: string;

  @ApiProperty({ example: 'databases' })
  category: string;

  @ApiProperty({ example: 100, required: false })
  views?: number;
}
