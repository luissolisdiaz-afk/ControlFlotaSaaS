import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Datos de la cuenta del dueño a la que las empresas transfieren (se muestran en su portal de pago). */
export interface BankTransferSettings {
  enabled: boolean;
  bankName: string;
  accountType: string;
  accountNumber: string;
  holderName: string;
  holderTaxId: string;
  /** Correo al que el banco envía el aviso de transferencia (opcional). */
  email: string | null;
  /** Texto libre: "Indica el número de factura en el comentario", etc. */
  instructions: string | null;
}

const KEY = 'bank_transfer';

/** Configuración de cobro de la plataforma (panel del dueño). No contiene secretos. */
@Injectable()
export class PaymentSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async bankTransfer(): Promise<BankTransferSettings | null> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: KEY } });
    return (row?.value ?? null) as BankTransferSettings | null;
  }

  async saveBankTransfer(input: BankTransferSettings, userId: string): Promise<BankTransferSettings> {
    const value = input as unknown as Prisma.InputJsonValue;
    await this.prisma.platformSetting.upsert({
      where: { key: KEY },
      create: { key: KEY, value, updatedById: userId },
      update: { value, updatedById: userId },
    });
    return input;
  }
}
