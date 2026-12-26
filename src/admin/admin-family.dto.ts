import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, Min,
  ValidateIf, ValidateNested,
} from 'class-validator';

const trimmed = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

// A field may be left out, but `null` is not a value for it.
const present = (_body: unknown, value: unknown) => value !== undefined;

export class HijriDateDto {
  @IsInt() @Min(1) @Max(30)
  day!: number;

  @IsInt() @Min(1) @Max(12)
  month!: number;

  @ValidateIf((_body, value) => value !== null) @IsInt() @Min(1300) @Max(1500)
  year!: number | null;
}

export class NewPersonDto {
  @Transform(trimmed) @IsString() @Length(1, 100)
  name!: string;

  @IsIn(['male', 'female'])
  gender!: 'male' | 'female';
}

export class NewChildDto extends NewPersonDto {
  /** Which spouse the child belongs to. Needed when the parent has a spouse. */
  @IsOptional() @IsString() @Length(1, 150)
  unionId?: string;
}

/** Only the fields that are sent are changed. */
export class PersonChangeDto {
  @ValidateIf(present) @Transform(trimmed) @IsString() @Length(1, 100)
  name?: string;

  @ValidateIf(present) @IsIn(['male', 'female'])
  gender?: 'male' | 'female';

  /** An empty text removes the city. */
  @ValidateIf(present) @Transform(trimmed) @IsString() @Length(0, 100)
  domicileCity?: string;

  /** An empty text removes the number. */
  @ValidateIf(present) @Transform(trimmed) @Matches(/^$|^(?=.{8,20}$)\+?[0-9 ()-]+$/)
  phoneNumber?: string;

  @ValidateIf(present) @IsBoolean()
  phoneShared?: boolean;

  @ValidateIf(present) @IsBoolean()
  deceased?: boolean;

  /** `null` removes the date. */
  @IsOptional() @ValidateNested() @Type(() => HijriDateDto)
  deathDate?: HijriDateDto | null;
}

export class ChildOrderDto {
  @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsString({ each: true })
  childIds!: string[];
}
