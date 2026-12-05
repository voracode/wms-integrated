-- CreateEnum
CREATE TYPE "Role" AS ENUM ('SUPER_ADMIN', 'WAREHOUSE_MANAGER', 'INVENTORY_CONTROLLER', 'OPERATOR', 'FINANCE_AUDITOR');

-- CreateEnum
CREATE TYPE "AppLocale" AS ENUM ('en', 'tet', 'pt', 'id');

-- CreateEnum
CREATE TYPE "ThemePreference" AS ENUM ('LIGHT', 'DARK', 'SYSTEM');

-- CreateEnum
CREATE TYPE "ZoneType" AS ENUM ('RECEIVING', 'STORAGE', 'PICKING', 'STAGING', 'SHIPPING', 'QUARANTINE', 'RETURNS', 'DAMAGED');

-- CreateEnum
CREATE TYPE "TemperatureClass" AS ENUM ('AMBIENT', 'CHILLED', 'FROZEN');

-- CreateEnum
CREATE TYPE "SizeClass" AS ENUM ('SMALL', 'MEDIUM', 'LARGE', 'PALLET');

-- CreateEnum
CREATE TYPE "BinStatus" AS ENUM ('ACTIVE', 'BLOCKED', 'MAINTENANCE');

-- CreateEnum
CREATE TYPE "TrackingType" AS ENUM ('NONE', 'BATCH', 'SERIAL');

-- CreateEnum
CREATE TYPE "AllocationStrategy" AS ENUM ('FIFO', 'FEFO');

-- CreateEnum
CREATE TYPE "CostingMethod" AS ENUM ('FIFO', 'MOVING_AVERAGE');

-- CreateEnum
CREATE TYPE "SkuStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'DISCONTINUED');

-- CreateEnum
CREATE TYPE "AbcClass" AS ENUM ('A', 'B', 'C');

-- CreateEnum
CREATE TYPE "BarcodeType" AS ENUM ('EAN13', 'UPC_A', 'CODE128', 'QR', 'RFID_EPC', 'INTERNAL');

-- CreateEnum
CREATE TYPE "BatchStatus" AS ENUM ('AVAILABLE', 'QUARANTINE', 'EXPIRED', 'BLOCKED');

-- CreateEnum
CREATE TYPE "SerialStatus" AS ENUM ('IN_STOCK', 'ALLOCATED', 'SHIPPED', 'RETURNED', 'QUARANTINE', 'SCRAPPED');

-- CreateEnum
CREATE TYPE "DocumentSource" AS ENUM ('MANUAL', 'ERP', 'MARKETPLACE', 'API');

-- CreateEnum
CREATE TYPE "StockStatus" AS ENUM ('PENDING_QC', 'AVAILABLE', 'QUARANTINE', 'DAMAGED', 'ON_HOLD');

-- CreateEnum
CREATE TYPE "StockMovementType" AS ENUM ('RECEIPT', 'STATUS_CHANGE', 'PUTAWAY', 'BIN_MOVE', 'PICK', 'SHIP', 'TRANSFER_OUT', 'TRANSFER_IN', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'RMA_RECEIPT', 'RETURN_TO_SUPPLIER', 'WRITE_OFF');

-- CreateEnum
CREATE TYPE "ReferenceType" AS ENUM ('PURCHASE_ORDER', 'GOODS_RECEIPT', 'PUTAWAY_TASK', 'STOCK_TRANSFER', 'STOCK_COUNT', 'SALES_ORDER', 'PICK_TASK', 'SHIPMENT', 'RMA', 'MANUAL', 'SYSTEM');

-- CreateEnum
CREATE TYPE "AdjustmentReason" AS ENUM ('COUNT_VARIANCE', 'DAMAGE', 'EXPIRY', 'LOSS', 'DATA_CORRECTION', 'OPENING_BALANCE', 'OTHER');

-- CreateEnum
CREATE TYPE "AllocationStatus" AS ENUM ('ACTIVE', 'PICKED', 'RELEASED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PurchaseOrderStatus" AS ENUM ('DRAFT', 'EXPECTED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "GoodsReceiptStatus" AS ENUM ('RECEIVING', 'QC_PENDING', 'QC_COMPLETED', 'PUTAWAY_PENDING', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "QcStatus" AS ENUM ('PENDING', 'QC_PASSED', 'QC_DAMAGED', 'QC_QUARANTINE', 'QC_MIXED');

-- CreateEnum
CREATE TYPE "PutawayStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TransferStatus" AS ENUM ('DRAFT', 'REQUESTED', 'APPROVED', 'IN_TRANSIT', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "StockCountType" AS ENUM ('CYCLE', 'FULL', 'SPOT');

-- CreateEnum
CREATE TYPE "StockCountStatus" AS ENUM ('DRAFT', 'IN_PROGRESS', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CountLineStatus" AS ENUM ('PENDING', 'COUNTED', 'RECOUNT_REQUIRED', 'VERIFIED');

-- CreateEnum
CREATE TYPE "RequisitionStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SENT_TO_ERP', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RequisitionTrigger" AS ENUM ('REORDER_POINT', 'MANUAL');

-- CreateEnum
CREATE TYPE "SalesChannelType" AS ENUM ('MARKETPLACE', 'ECOMMERCE', 'B2B', 'MANUAL');

-- CreateEnum
CREATE TYPE "SalesOrderStatus" AS ENUM ('PENDING', 'ALLOCATED', 'PARTIALLY_ALLOCATED', 'BACKORDER', 'PICKING', 'PICKED', 'PACKING', 'PACKED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURNED');

-- CreateEnum
CREATE TYPE "OrderPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "PickStrategy" AS ENUM ('SINGLE_ORDER', 'BATCH', 'WAVE');

-- CreateEnum
CREATE TYPE "PickWaveStatus" AS ENUM ('OPEN', 'RELEASED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PickTaskStatus" AS ENUM ('PENDING', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'SHORT_PICKED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PackageStatus" AS ENUM ('OPEN', 'PACKED', 'LABELED', 'SHIPPED');

-- CreateEnum
CREATE TYPE "ShipmentStatus" AS ENUM ('PENDING', 'LABEL_CREATED', 'MANIFESTED', 'HANDED_OVER', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED_DELIVERY', 'RETURNED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ManifestStatus" AS ENUM ('OPEN', 'CLOSED', 'HANDED_OVER');

-- CreateEnum
CREATE TYPE "RmaStatus" AS ENUM ('RMA_PENDING', 'AUTHORIZED', 'IN_TRANSIT', 'RECEIVED', 'INSPECTED', 'COMPLETED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RmaReason" AS ENUM ('DEFECTIVE', 'WRONG_ITEM', 'DAMAGED_IN_TRANSIT', 'NOT_AS_DESCRIBED', 'CHANGED_MIND', 'EXPIRED', 'OTHER');

-- CreateEnum
CREATE TYPE "RmaDisposition" AS ENUM ('PENDING', 'RESTOCK', 'RETURN_TO_SUPPLIER', 'WRITE_OFF');

-- CreateEnum
CREATE TYPE "JournalType" AS ENUM ('GRNI', 'COGS', 'INVENTORY_ADJUSTMENT');

-- CreateEnum
CREATE TYPE "JournalStatus" AS ENUM ('PENDING', 'POSTED', 'FAILED');

-- CreateEnum
CREATE TYPE "IntegrationSystem" AS ENUM ('ERP', 'ACCOUNTING', 'MARKETPLACE', 'TMS');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'PUBLISHED', 'FAILED');

-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('PENDING', 'IN_FLIGHT', 'SUCCEEDED', 'RETRYING', 'DEAD');

-- CreateEnum
CREATE TYPE "IdempotencyStatus" AS ENUM ('IN_PROGRESS', 'COMPLETED');

-- CreateEnum
CREATE TYPE "AuditSource" AS ENUM ('UI', 'API', 'INTEGRATION', 'SYSTEM');

-- CreateEnum
CREATE TYPE "LaborActivity" AS ENUM ('RECEIVING', 'QC', 'PUTAWAY', 'PICKING', 'PACKING', 'SHIPPING', 'COUNTING');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "allWarehouses" BOOLEAN NOT NULL DEFAULT false,
    "employeeCode" TEXT,
    "phone" TEXT,
    "locale" "AppLocale" NOT NULL DEFAULT 'en',
    "theme" "ThemePreference" NOT NULL DEFAULT 'SYSTEM',
    "defaultWarehouseId" UUID,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "passwordChangedAt" TIMESTAMP(3),
    "failedLoginCount" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_warehouses" (
    "userId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_warehouses_pkey" PRIMARY KEY ("userId","warehouseId")
);

-- CreateTable
CREATE TABLE "warehouses" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "addressLine1" TEXT,
    "addressLine2" TEXT,
    "city" TEXT,
    "municipality" TEXT,
    "postalCode" TEXT,
    "country" TEXT NOT NULL DEFAULT 'TL',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Dili',
    "contactName" TEXT,
    "contactPhone" TEXT,
    "contactEmail" TEXT,
    "externalId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "warehouses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "zones" (
    "id" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "ZoneType" NOT NULL,
    "temperatureClass" "TemperatureClass" NOT NULL DEFAULT 'AMBIENT',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "zones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bins" (
    "id" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "zoneId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "barcode" TEXT,
    "aisle" TEXT,
    "rack" TEXT,
    "level" TEXT,
    "position" TEXT,
    "pickSequence" INTEGER NOT NULL DEFAULT 0,
    "sizeClass" "SizeClass" NOT NULL DEFAULT 'MEDIUM',
    "maxWeightKg" DECIMAL(10,3),
    "maxVolumeM3" DECIMAL(10,4),
    "maxUnits" DECIMAL(14,3),
    "isPickFace" BOOLEAN NOT NULL DEFAULT false,
    "allowMixedSku" BOOLEAN NOT NULL DEFAULT true,
    "status" "BinStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "putaway_rules" (
    "id" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "categoryId" UUID,
    "temperatureClass" "TemperatureClass",
    "sizeClass" "SizeClass",
    "targetZoneId" UUID NOT NULL,
    "preferPickFace" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "putaway_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sku_categories" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parentId" UUID,
    "defaultTemperatureClass" "TemperatureClass" NOT NULL DEFAULT 'AMBIENT',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sku_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "skus" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "categoryId" UUID NOT NULL,
    "brand" TEXT,
    "baseUom" TEXT NOT NULL DEFAULT 'EA',
    "unitsPerCase" INTEGER,
    "trackingType" "TrackingType" NOT NULL DEFAULT 'NONE',
    "hasExpiry" BOOLEAN NOT NULL DEFAULT false,
    "shelfLifeDays" INTEGER,
    "minRemainingShelfLifeDays" INTEGER,
    "allocationStrategy" "AllocationStrategy" NOT NULL DEFAULT 'FIFO',
    "costingMethod" "CostingMethod" NOT NULL DEFAULT 'MOVING_AVERAGE',
    "standardCost" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "listPrice" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "weightKg" DECIMAL(10,3),
    "lengthCm" DECIMAL(8,2),
    "widthCm" DECIMAL(8,2),
    "heightCm" DECIMAL(8,2),
    "temperatureClass" "TemperatureClass" NOT NULL DEFAULT 'AMBIENT',
    "sizeClass" "SizeClass" NOT NULL DEFAULT 'SMALL',
    "isHazmat" BOOLEAN NOT NULL DEFAULT false,
    "abcClass" "AbcClass",
    "abcClassifiedAt" TIMESTAMP(3),
    "status" "SkuStatus" NOT NULL DEFAULT 'ACTIVE',
    "source" "DocumentSource" NOT NULL DEFAULT 'MANUAL',
    "externalId" TEXT,
    "imageUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "skus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sku_barcodes" (
    "id" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "barcode" TEXT NOT NULL,
    "type" "BarcodeType" NOT NULL DEFAULT 'EAN13',
    "packQty" INTEGER NOT NULL DEFAULT 1,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sku_barcodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contactName" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "addressLine1" TEXT,
    "city" TEXT,
    "country" TEXT NOT NULL DEFAULT 'TL',
    "taxId" TEXT,
    "paymentTermsDays" INTEGER NOT NULL DEFAULT 30,
    "leadTimeDays" INTEGER NOT NULL DEFAULT 7,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "source" "DocumentSource" NOT NULL DEFAULT 'MANUAL',
    "externalId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sku_suppliers" (
    "id" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "supplierSku" TEXT,
    "unitCost" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "minOrderQty" DECIMAL(14,3) NOT NULL DEFAULT 1,
    "leadTimeDays" INTEGER,
    "isPreferred" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sku_suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sku_warehouse_settings" (
    "id" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "isStocked" BOOLEAN NOT NULL DEFAULT true,
    "reorderPoint" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "reorderQty" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "minStock" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "maxStock" DECIMAL(14,3),
    "safetyStock" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "defaultPickBinId" UUID,
    "preferredZoneId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sku_warehouse_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "batches" (
    "id" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "batchNo" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "supplierId" UUID,
    "supplierLotNo" TEXT,
    "manufactureDate" DATE,
    "expiryDate" DATE,
    "status" "BatchStatus" NOT NULL DEFAULT 'AVAILABLE',
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "serial_numbers" (
    "id" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "serialNo" TEXT NOT NULL,
    "rfidEpc" TEXT,
    "batchId" UUID,
    "status" "SerialStatus" NOT NULL DEFAULT 'IN_STOCK',
    "warehouseId" UUID,
    "binId" UUID,
    "goodsReceiptLineId" UUID,
    "salesOrderLineId" UUID,
    "shipmentId" UUID,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "shippedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "serial_numbers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "couriers" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "trackingUrlTemplate" TEXT,
    "tmsCarrierCode" TEXT,
    "serviceLevels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "couriers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_channels" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "SalesChannelType" NOT NULL,
    "atpSharePercent" DECIMAL(5,2) NOT NULL DEFAULT 100,
    "slaHours" INTEGER NOT NULL DEFAULT 24,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_listings" (
    "id" UUID NOT NULL,
    "salesChannelId" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "externalSku" TEXT NOT NULL,
    "externalListingId" TEXT,
    "lastPushedQty" DECIMAL(14,3),
    "lastPushedAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_listings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_settings" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "description" TEXT,
    "updatedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_sequences" (
    "id" UUID NOT NULL,
    "prefix" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'GLOBAL',
    "period" TEXT NOT NULL,
    "lastValue" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_sequences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_orders" (
    "id" UUID NOT NULL,
    "poNumber" TEXT NOT NULL,
    "supplierId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "status" "PurchaseOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "source" "DocumentSource" NOT NULL DEFAULT 'MANUAL',
    "externalId" TEXT,
    "orderDate" DATE NOT NULL,
    "expectedDate" DATE,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "totalAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_lines" (
    "id" UUID NOT NULL,
    "purchaseOrderId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "skuId" UUID NOT NULL,
    "qtyOrdered" DECIMAL(14,3) NOT NULL,
    "qtyReceived" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyCancelled" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "unitCost" DECIMAL(18,4) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purchase_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipts" (
    "id" UUID NOT NULL,
    "grnNumber" TEXT NOT NULL,
    "warehouseId" UUID NOT NULL,
    "purchaseOrderId" UUID,
    "supplierId" UUID NOT NULL,
    "status" "GoodsReceiptStatus" NOT NULL DEFAULT 'RECEIVING',
    "receivingBinId" UUID,
    "deliveryNoteNo" TEXT,
    "carrierName" TEXT,
    "vehiclePlate" TEXT,
    "dockDoor" TEXT,
    "receivedById" UUID,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "goods_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipt_lines" (
    "id" UUID NOT NULL,
    "goodsReceiptId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "purchaseOrderLineId" UUID,
    "skuId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "qtyExpected" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyReceived" DECIMAL(14,3) NOT NULL,
    "qtyPassed" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyDamaged" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyQuarantined" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "unitCost" DECIMAL(18,4) NOT NULL,
    "qcStatus" "QcStatus" NOT NULL DEFAULT 'PENDING',
    "qcNotes" TEXT,
    "qcById" UUID,
    "qcAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "goods_receipt_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "putaway_tasks" (
    "id" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "goodsReceiptLineId" UUID,
    "skuId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "qty" DECIMAL(14,3) NOT NULL,
    "stockStatus" "StockStatus" NOT NULL DEFAULT 'AVAILABLE',
    "status" "PutawayStatus" NOT NULL DEFAULT 'PENDING',
    "fromBinId" UUID,
    "suggestedBinId" UUID,
    "suggestionReason" TEXT,
    "actualBinId" UUID,
    "assignedToId" UUID,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "putaway_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_balances" (
    "id" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "binId" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "status" "StockStatus" NOT NULL DEFAULT 'AVAILABLE',
    "qtyOnHand" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyAllocated" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "lastMovementAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_ledger" (
    "id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "warehouseId" UUID NOT NULL,
    "binId" UUID,
    "skuId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "serialNumberId" UUID,
    "movementType" "StockMovementType" NOT NULL,
    "stockStatus" "StockStatus" NOT NULL,
    "qtyChange" DECIMAL(14,3) NOT NULL,
    "qtyAfter" DECIMAL(14,3) NOT NULL,
    "unitCost" DECIMAL(18,4),
    "valueChange" DECIMAL(18,2),
    "referenceType" "ReferenceType" NOT NULL,
    "referenceId" UUID,
    "referenceNo" TEXT,
    "reason" "AdjustmentReason",
    "note" TEXT,
    "performedById" UUID,
    "correlationId" UUID,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_allocations" (
    "id" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "salesOrderLineId" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "binId" UUID NOT NULL,
    "qty" DECIMAL(14,3) NOT NULL,
    "strategy" "AllocationStrategy" NOT NULL,
    "status" "AllocationStatus" NOT NULL DEFAULT 'ACTIVE',
    "allocatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_layers" (
    "id" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "goodsReceiptLineId" UUID,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "qtyReceived" DECIMAL(14,3) NOT NULL,
    "qtyRemaining" DECIMAL(14,3) NOT NULL,
    "unitCost" DECIMAL(18,4) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cost_layers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_valuations" (
    "id" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "qtyOnHand" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "avgUnitCost" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "totalValue" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inventory_valuations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfers" (
    "id" UUID NOT NULL,
    "transferNumber" TEXT NOT NULL,
    "fromWarehouseId" UUID NOT NULL,
    "toWarehouseId" UUID NOT NULL,
    "status" "TransferStatus" NOT NULL DEFAULT 'DRAFT',
    "requestedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "shippedAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdById" UUID,
    "approvedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_transfer_lines" (
    "id" UUID NOT NULL,
    "transferId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "skuId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "fromBinId" UUID,
    "toBinId" UUID,
    "qtyRequested" DECIMAL(14,3) NOT NULL,
    "qtyShipped" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyReceived" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_transfer_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_counts" (
    "id" UUID NOT NULL,
    "countNumber" TEXT NOT NULL,
    "warehouseId" UUID NOT NULL,
    "type" "StockCountType" NOT NULL DEFAULT 'CYCLE',
    "status" "StockCountStatus" NOT NULL DEFAULT 'DRAFT',
    "zoneId" UUID,
    "isBlind" BOOLEAN NOT NULL DEFAULT true,
    "scheduledFor" DATE,
    "snapshotAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "notes" TEXT,
    "createdById" UUID,
    "approvedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_count_lines" (
    "id" UUID NOT NULL,
    "stockCountId" UUID NOT NULL,
    "binId" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "status" "CountLineStatus" NOT NULL DEFAULT 'PENDING',
    "snapshotQty" DECIMAL(14,3) NOT NULL,
    "countedQty" DECIMAL(14,3),
    "countedAt" TIMESTAMP(3),
    "systemQtyAtApproval" DECIMAL(14,3),
    "varianceQty" DECIMAL(14,3),
    "varianceValue" DECIMAL(18,2),
    "recountCount" INTEGER NOT NULL DEFAULT 0,
    "countedById" UUID,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_requisitions" (
    "id" UUID NOT NULL,
    "prNumber" TEXT NOT NULL,
    "warehouseId" UUID NOT NULL,
    "supplierId" UUID,
    "status" "RequisitionStatus" NOT NULL DEFAULT 'DRAFT',
    "trigger" "RequisitionTrigger" NOT NULL DEFAULT 'REORDER_POINT',
    "neededBy" DATE,
    "approvedAt" TIMESTAMP(3),
    "sentToErpAt" TIMESTAMP(3),
    "externalRef" TEXT,
    "notes" TEXT,
    "createdById" UUID,
    "approvedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purchase_requisitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_requisition_lines" (
    "id" UUID NOT NULL,
    "requisitionId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "skuId" UUID NOT NULL,
    "qtyAvailable" DECIMAL(14,3) NOT NULL,
    "qtyOnOrder" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "reorderPoint" DECIMAL(14,3) NOT NULL,
    "qtySuggested" DECIMAL(14,3) NOT NULL,
    "qtyApproved" DECIMAL(14,3),
    "estimatedUnitCost" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "purchase_requisition_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_orders" (
    "id" UUID NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "salesChannelId" UUID NOT NULL,
    "externalOrderId" TEXT NOT NULL,
    "warehouseId" UUID NOT NULL,
    "status" "SalesOrderStatus" NOT NULL DEFAULT 'PENDING',
    "priority" "OrderPriority" NOT NULL DEFAULT 'NORMAL',
    "orderedAt" TIMESTAMP(3) NOT NULL,
    "slaDueAt" TIMESTAMP(3) NOT NULL,
    "allocatedAt" TIMESTAMP(3),
    "shippedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "cancelRequestedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "customerName" TEXT NOT NULL,
    "customerEmail" TEXT,
    "customerPhone" TEXT,
    "shipToName" TEXT NOT NULL,
    "shipToPhone" TEXT,
    "shipToLine1" TEXT NOT NULL,
    "shipToLine2" TEXT,
    "shipToCity" TEXT,
    "shipToMunicipality" TEXT,
    "shipToPostalCode" TEXT,
    "shipToCountry" TEXT NOT NULL DEFAULT 'TL',
    "shippingMethod" TEXT,
    "preferredCourierId" UUID,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "subtotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "shippingFee" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "rawPayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_order_lines" (
    "id" UUID NOT NULL,
    "salesOrderId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "skuId" UUID NOT NULL,
    "externalLineId" TEXT,
    "qtyOrdered" DECIMAL(14,3) NOT NULL,
    "qtyAllocated" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyPicked" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyPacked" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyShipped" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyCancelled" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "unitPrice" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "lineTotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pick_waves" (
    "id" UUID NOT NULL,
    "waveNumber" TEXT NOT NULL,
    "warehouseId" UUID NOT NULL,
    "strategy" "PickStrategy" NOT NULL DEFAULT 'WAVE',
    "status" "PickWaveStatus" NOT NULL DEFAULT 'OPEN',
    "releasedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pick_waves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pick_tasks" (
    "id" UUID NOT NULL,
    "taskNumber" TEXT NOT NULL,
    "warehouseId" UUID NOT NULL,
    "waveId" UUID,
    "salesOrderId" UUID NOT NULL,
    "salesOrderLineId" UUID NOT NULL,
    "allocationId" UUID,
    "skuId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "binId" UUID NOT NULL,
    "qtyToPick" DECIMAL(14,3) NOT NULL,
    "qtyPicked" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyShort" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "routeSequence" INTEGER NOT NULL DEFAULT 0,
    "status" "PickTaskStatus" NOT NULL DEFAULT 'PENDING',
    "scanVerified" BOOLEAN NOT NULL DEFAULT false,
    "assignedToId" UUID,
    "assignedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pick_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "packages" (
    "id" UUID NOT NULL,
    "packageNumber" TEXT NOT NULL,
    "warehouseId" UUID NOT NULL,
    "salesOrderId" UUID NOT NULL,
    "shipmentId" UUID,
    "status" "PackageStatus" NOT NULL DEFAULT 'OPEN',
    "weightKg" DECIMAL(10,3),
    "lengthCm" DECIMAL(8,2),
    "widthCm" DECIMAL(8,2),
    "heightCm" DECIMAL(8,2),
    "scanVerified" BOOLEAN NOT NULL DEFAULT false,
    "packedById" UUID,
    "packedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "package_items" (
    "id" UUID NOT NULL,
    "packageId" UUID NOT NULL,
    "salesOrderLineId" UUID NOT NULL,
    "skuId" UUID NOT NULL,
    "batchId" UUID,
    "serialNumberId" UUID,
    "qty" DECIMAL(14,3) NOT NULL,
    "scannedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "package_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipments" (
    "id" UUID NOT NULL,
    "shipmentNumber" TEXT NOT NULL,
    "warehouseId" UUID NOT NULL,
    "salesOrderId" UUID NOT NULL,
    "courierId" UUID NOT NULL,
    "manifestId" UUID,
    "status" "ShipmentStatus" NOT NULL DEFAULT 'PENDING',
    "awbNumber" TEXT,
    "serviceLevel" TEXT,
    "weightKg" DECIMAL(10,3),
    "shippingCost" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "labelUrl" TEXT,
    "tmsRateQuoteId" TEXT,
    "tmsBookingRef" TEXT,
    "pickupScheduledAt" TIMESTAMP(3),
    "handedOverAt" TIMESTAMP(3),
    "shippedAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "podUrl" TEXT,
    "podSignedBy" TEXT,
    "podAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_tracking_events" (
    "id" UUID NOT NULL,
    "shipmentId" UUID NOT NULL,
    "externalEventId" TEXT,
    "status" TEXT NOT NULL,
    "description" TEXT,
    "location" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'TMS',
    "rawPayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_tracking_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatch_manifests" (
    "id" UUID NOT NULL,
    "manifestNumber" TEXT NOT NULL,
    "warehouseId" UUID NOT NULL,
    "courierId" UUID NOT NULL,
    "status" "ManifestStatus" NOT NULL DEFAULT 'OPEN',
    "driverName" TEXT,
    "vehiclePlate" TEXT,
    "receivedByName" TEXT,
    "signatureData" TEXT,
    "closedAt" TIMESTAMP(3),
    "handedOverAt" TIMESTAMP(3),
    "createdById" UUID,
    "handedOverById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dispatch_manifests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rmas" (
    "id" UUID NOT NULL,
    "rmaNumber" TEXT NOT NULL,
    "warehouseId" UUID NOT NULL,
    "salesOrderId" UUID,
    "status" "RmaStatus" NOT NULL DEFAULT 'RMA_PENDING',
    "reason" "RmaReason" NOT NULL,
    "customerName" TEXT NOT NULL,
    "customerEmail" TEXT,
    "customerPhone" TEXT,
    "externalRef" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "authorizedAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "resolutionNotes" TEXT,
    "createdById" UUID,
    "authorizedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rmas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rma_lines" (
    "id" UUID NOT NULL,
    "rmaId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "salesOrderLineId" UUID,
    "skuId" UUID NOT NULL,
    "batchId" UUID,
    "serialNumberId" UUID,
    "qtyRequested" DECIMAL(14,3) NOT NULL,
    "qtyReceived" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyRestocked" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyReturnedToSupplier" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "qtyWrittenOff" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "disposition" "RmaDisposition" NOT NULL DEFAULT 'PENDING',
    "inspectionNotes" TEXT,
    "inspectedById" UUID,
    "inspectedAt" TIMESTAMP(3),
    "restockBinId" UUID,
    "supplierId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rma_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" UUID NOT NULL,
    "entryNumber" TEXT NOT NULL,
    "type" "JournalType" NOT NULL,
    "status" "JournalStatus" NOT NULL DEFAULT 'PENDING',
    "warehouseId" UUID NOT NULL,
    "entryDate" DATE NOT NULL,
    "referenceType" "ReferenceType" NOT NULL,
    "referenceId" UUID,
    "referenceNo" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "totalAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "description" TEXT,
    "outboxEventId" UUID,
    "postedAt" TIMESTAMP(3),
    "externalJournalId" TEXT,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_lines" (
    "id" UUID NOT NULL,
    "journalEntryId" UUID NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "accountCode" TEXT NOT NULL,
    "accountName" TEXT,
    "debit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "skuId" UUID,
    "description" TEXT,

    CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_keys" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "system" "IntegrationSystem" NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "rateLimitPerMinute" INTEGER NOT NULL DEFAULT 600,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "lastUsedIp" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_endpoints" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "system" "IntegrationSystem" NOT NULL,
    "url" TEXT NOT NULL,
    "subscribedEvents" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "signingSecretEnc" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "timeoutMs" INTEGER NOT NULL DEFAULT 10000,
    "maxAttempts" INTEGER NOT NULL DEFAULT 8,
    "headers" JSONB,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "lastSuccessAt" TIMESTAMP(3),
    "lastFailureAt" TIMESTAMP(3),
    "disabledAt" TIMESTAMP(3),
    "disabledReason" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "aggregateType" TEXT NOT NULL,
    "aggregateId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "eventVersion" INTEGER NOT NULL DEFAULT 1,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "lockedBy" TEXT,
    "publishedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "correlationId" TEXT,
    "dedupeKey" TEXT,
    "warehouseId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL,
    "outboxEventId" UUID NOT NULL,
    "endpointId" UUID NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 8,
    "nextAttemptAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastHttpStatus" INTEGER,
    "lastError" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "deadLetteredAt" TIMESTAMP(3),
    "deadLetterReason" TEXT,
    "replayedAt" TIMESTAMP(3),
    "replayedById" UUID,
    "bullJobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_delivery_attempts" (
    "id" UUID NOT NULL,
    "deliveryId" UUID NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "durationMs" INTEGER,
    "httpStatus" INTEGER,
    "success" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "responseSnippet" VARCHAR(2000),

    CONSTRAINT "webhook_delivery_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_logs" (
    "id" UUID NOT NULL,
    "principal" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" "IdempotencyStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "responseStatus" INTEGER,
    "responseBody" JSONB,
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "idempotency_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_sync_states" (
    "id" UUID NOT NULL,
    "system" "IntegrationSystem" NOT NULL,
    "resource" TEXT NOT NULL,
    "cursor" TEXT,
    "lastSyncedAt" TIMESTAMP(3),
    "lastStatus" TEXT,
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_sync_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" UUID,
    "userEmail" TEXT,
    "userRole" "Role",
    "apiKeyId" UUID,
    "source" "AuditSource" NOT NULL DEFAULT 'UI',
    "warehouseId" UUID,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "before" JSONB,
    "after" JSONB,
    "metadata" JSONB,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "requestId" TEXT,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "labor_logs" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "warehouseId" UUID NOT NULL,
    "activity" "LaborActivity" NOT NULL,
    "referenceType" "ReferenceType",
    "referenceId" UUID,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "durationSeconds" INTEGER,
    "units" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "errors" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "labor_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_employeeCode_key" ON "users"("employeeCode");

-- CreateIndex
CREATE INDEX "users_role_idx" ON "users"("role");

-- CreateIndex
CREATE INDEX "users_isActive_idx" ON "users"("isActive");

-- CreateIndex
CREATE INDEX "user_warehouses_warehouseId_idx" ON "user_warehouses"("warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "warehouses_code_key" ON "warehouses"("code");

-- CreateIndex
CREATE UNIQUE INDEX "warehouses_externalId_key" ON "warehouses"("externalId");

-- CreateIndex
CREATE INDEX "zones_warehouseId_type_idx" ON "zones"("warehouseId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "zones_warehouseId_code_key" ON "zones"("warehouseId", "code");

-- CreateIndex
CREATE INDEX "bins_zoneId_idx" ON "bins"("zoneId");

-- CreateIndex
CREATE INDEX "bins_warehouseId_pickSequence_idx" ON "bins"("warehouseId", "pickSequence");

-- CreateIndex
CREATE INDEX "bins_warehouseId_status_idx" ON "bins"("warehouseId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "bins_warehouseId_code_key" ON "bins"("warehouseId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "bins_warehouseId_barcode_key" ON "bins"("warehouseId", "barcode");

-- CreateIndex
CREATE INDEX "putaway_rules_warehouseId_isActive_priority_idx" ON "putaway_rules"("warehouseId", "isActive", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "sku_categories_code_key" ON "sku_categories"("code");

-- CreateIndex
CREATE UNIQUE INDEX "skus_code_key" ON "skus"("code");

-- CreateIndex
CREATE INDEX "skus_categoryId_idx" ON "skus"("categoryId");

-- CreateIndex
CREATE INDEX "skus_status_idx" ON "skus"("status");

-- CreateIndex
CREATE INDEX "skus_name_idx" ON "skus"("name");

-- CreateIndex
CREATE INDEX "skus_abcClass_idx" ON "skus"("abcClass");

-- CreateIndex
CREATE UNIQUE INDEX "skus_source_externalId_key" ON "skus"("source", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "sku_barcodes_barcode_key" ON "sku_barcodes"("barcode");

-- CreateIndex
CREATE INDEX "sku_barcodes_skuId_idx" ON "sku_barcodes"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_code_key" ON "suppliers"("code");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_source_externalId_key" ON "suppliers"("source", "externalId");

-- CreateIndex
CREATE INDEX "sku_suppliers_supplierId_idx" ON "sku_suppliers"("supplierId");

-- CreateIndex
CREATE UNIQUE INDEX "sku_suppliers_skuId_supplierId_key" ON "sku_suppliers"("skuId", "supplierId");

-- CreateIndex
CREATE INDEX "sku_warehouse_settings_warehouseId_idx" ON "sku_warehouse_settings"("warehouseId");

-- CreateIndex
CREATE UNIQUE INDEX "sku_warehouse_settings_skuId_warehouseId_key" ON "sku_warehouse_settings"("skuId", "warehouseId");

-- CreateIndex
CREATE INDEX "batches_expiryDate_idx" ON "batches"("expiryDate");

-- CreateIndex
CREATE INDEX "batches_skuId_expiryDate_idx" ON "batches"("skuId", "expiryDate");

-- CreateIndex
CREATE INDEX "batches_status_idx" ON "batches"("status");

-- CreateIndex
CREATE UNIQUE INDEX "batches_skuId_batchNo_key" ON "batches"("skuId", "batchNo");

-- CreateIndex
CREATE UNIQUE INDEX "serial_numbers_rfidEpc_key" ON "serial_numbers"("rfidEpc");

-- CreateIndex
CREATE INDEX "serial_numbers_warehouseId_status_idx" ON "serial_numbers"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "serial_numbers_binId_idx" ON "serial_numbers"("binId");

-- CreateIndex
CREATE UNIQUE INDEX "serial_numbers_skuId_serialNo_key" ON "serial_numbers"("skuId", "serialNo");

-- CreateIndex
CREATE UNIQUE INDEX "couriers_code_key" ON "couriers"("code");

-- CreateIndex
CREATE UNIQUE INDEX "sales_channels_code_key" ON "sales_channels"("code");

-- CreateIndex
CREATE INDEX "channel_listings_skuId_idx" ON "channel_listings"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_listings_salesChannelId_skuId_key" ON "channel_listings"("salesChannelId", "skuId");

-- CreateIndex
CREATE UNIQUE INDEX "channel_listings_salesChannelId_externalSku_key" ON "channel_listings"("salesChannelId", "externalSku");

-- CreateIndex
CREATE UNIQUE INDEX "system_settings_key_key" ON "system_settings"("key");

-- CreateIndex
CREATE UNIQUE INDEX "document_sequences_prefix_scope_period_key" ON "document_sequences"("prefix", "scope", "period");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_poNumber_key" ON "purchase_orders"("poNumber");

-- CreateIndex
CREATE INDEX "purchase_orders_warehouseId_status_idx" ON "purchase_orders"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "purchase_orders_supplierId_idx" ON "purchase_orders"("supplierId");

-- CreateIndex
CREATE INDEX "purchase_orders_expectedDate_idx" ON "purchase_orders"("expectedDate");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_source_externalId_key" ON "purchase_orders"("source", "externalId");

-- CreateIndex
CREATE INDEX "purchase_order_lines_skuId_idx" ON "purchase_order_lines"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_order_lines_purchaseOrderId_lineNo_key" ON "purchase_order_lines"("purchaseOrderId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipts_grnNumber_key" ON "goods_receipts"("grnNumber");

-- CreateIndex
CREATE INDEX "goods_receipts_warehouseId_status_idx" ON "goods_receipts"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "goods_receipts_purchaseOrderId_idx" ON "goods_receipts"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "goods_receipts_receivedAt_idx" ON "goods_receipts"("receivedAt");

-- CreateIndex
CREATE INDEX "goods_receipt_lines_skuId_idx" ON "goods_receipt_lines"("skuId");

-- CreateIndex
CREATE INDEX "goods_receipt_lines_batchId_idx" ON "goods_receipt_lines"("batchId");

-- CreateIndex
CREATE INDEX "goods_receipt_lines_qcStatus_idx" ON "goods_receipt_lines"("qcStatus");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipt_lines_goodsReceiptId_lineNo_key" ON "goods_receipt_lines"("goodsReceiptId", "lineNo");

-- CreateIndex
CREATE INDEX "putaway_tasks_warehouseId_status_idx" ON "putaway_tasks"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "putaway_tasks_assignedToId_status_idx" ON "putaway_tasks"("assignedToId", "status");

-- CreateIndex
CREATE INDEX "putaway_tasks_goodsReceiptLineId_idx" ON "putaway_tasks"("goodsReceiptLineId");

-- CreateIndex
CREATE INDEX "stock_balances_warehouseId_skuId_status_idx" ON "stock_balances"("warehouseId", "skuId", "status");

-- CreateIndex
CREATE INDEX "stock_balances_skuId_batchId_idx" ON "stock_balances"("skuId", "batchId");

-- CreateIndex
CREATE INDEX "stock_balances_binId_idx" ON "stock_balances"("binId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_balances_binId_skuId_batchId_status_key" ON "stock_balances"("binId", "skuId", "batchId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "stock_ledger_seq_key" ON "stock_ledger"("seq");

-- CreateIndex
CREATE INDEX "stock_ledger_skuId_occurredAt_idx" ON "stock_ledger"("skuId", "occurredAt");

-- CreateIndex
CREATE INDEX "stock_ledger_warehouseId_occurredAt_idx" ON "stock_ledger"("warehouseId", "occurredAt");

-- CreateIndex
CREATE INDEX "stock_ledger_binId_occurredAt_idx" ON "stock_ledger"("binId", "occurredAt");

-- CreateIndex
CREATE INDEX "stock_ledger_batchId_idx" ON "stock_ledger"("batchId");

-- CreateIndex
CREATE INDEX "stock_ledger_referenceType_referenceId_idx" ON "stock_ledger"("referenceType", "referenceId");

-- CreateIndex
CREATE INDEX "stock_ledger_movementType_occurredAt_idx" ON "stock_ledger"("movementType", "occurredAt");

-- CreateIndex
CREATE INDEX "stock_ledger_correlationId_idx" ON "stock_ledger"("correlationId");

-- CreateIndex
CREATE INDEX "stock_allocations_salesOrderLineId_status_idx" ON "stock_allocations"("salesOrderLineId", "status");

-- CreateIndex
CREATE INDEX "stock_allocations_warehouseId_skuId_status_idx" ON "stock_allocations"("warehouseId", "skuId", "status");

-- CreateIndex
CREATE INDEX "stock_allocations_binId_skuId_batchId_status_idx" ON "stock_allocations"("binId", "skuId", "batchId", "status");

-- CreateIndex
CREATE INDEX "cost_layers_warehouseId_skuId_receivedAt_idx" ON "cost_layers"("warehouseId", "skuId", "receivedAt");

-- CreateIndex
CREATE INDEX "cost_layers_warehouseId_skuId_qtyRemaining_idx" ON "cost_layers"("warehouseId", "skuId", "qtyRemaining");

-- CreateIndex
CREATE INDEX "inventory_valuations_skuId_idx" ON "inventory_valuations"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_valuations_warehouseId_skuId_key" ON "inventory_valuations"("warehouseId", "skuId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfers_transferNumber_key" ON "stock_transfers"("transferNumber");

-- CreateIndex
CREATE INDEX "stock_transfers_fromWarehouseId_status_idx" ON "stock_transfers"("fromWarehouseId", "status");

-- CreateIndex
CREATE INDEX "stock_transfers_toWarehouseId_status_idx" ON "stock_transfers"("toWarehouseId", "status");

-- CreateIndex
CREATE INDEX "stock_transfer_lines_skuId_idx" ON "stock_transfer_lines"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_transfer_lines_transferId_lineNo_key" ON "stock_transfer_lines"("transferId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_countNumber_key" ON "stock_counts"("countNumber");

-- CreateIndex
CREATE INDEX "stock_counts_warehouseId_status_idx" ON "stock_counts"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "stock_count_lines_skuId_idx" ON "stock_count_lines"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_count_lines_stockCountId_binId_skuId_batchId_key" ON "stock_count_lines"("stockCountId", "binId", "skuId", "batchId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_requisitions_prNumber_key" ON "purchase_requisitions"("prNumber");

-- CreateIndex
CREATE INDEX "purchase_requisitions_warehouseId_status_idx" ON "purchase_requisitions"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "purchase_requisition_lines_skuId_idx" ON "purchase_requisition_lines"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_requisition_lines_requisitionId_lineNo_key" ON "purchase_requisition_lines"("requisitionId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "sales_orders_orderNumber_key" ON "sales_orders"("orderNumber");

-- CreateIndex
CREATE INDEX "sales_orders_warehouseId_status_slaDueAt_idx" ON "sales_orders"("warehouseId", "status", "slaDueAt");

-- CreateIndex
CREATE INDEX "sales_orders_status_slaDueAt_idx" ON "sales_orders"("status", "slaDueAt");

-- CreateIndex
CREATE INDEX "sales_orders_orderedAt_idx" ON "sales_orders"("orderedAt");

-- CreateIndex
CREATE UNIQUE INDEX "sales_orders_salesChannelId_externalOrderId_key" ON "sales_orders"("salesChannelId", "externalOrderId");

-- CreateIndex
CREATE INDEX "sales_order_lines_skuId_idx" ON "sales_order_lines"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "sales_order_lines_salesOrderId_lineNo_key" ON "sales_order_lines"("salesOrderId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "pick_waves_waveNumber_key" ON "pick_waves"("waveNumber");

-- CreateIndex
CREATE INDEX "pick_waves_warehouseId_status_idx" ON "pick_waves"("warehouseId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "pick_tasks_taskNumber_key" ON "pick_tasks"("taskNumber");

-- CreateIndex
CREATE UNIQUE INDEX "pick_tasks_allocationId_key" ON "pick_tasks"("allocationId");

-- CreateIndex
CREATE INDEX "pick_tasks_warehouseId_status_idx" ON "pick_tasks"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "pick_tasks_waveId_routeSequence_idx" ON "pick_tasks"("waveId", "routeSequence");

-- CreateIndex
CREATE INDEX "pick_tasks_assignedToId_status_idx" ON "pick_tasks"("assignedToId", "status");

-- CreateIndex
CREATE INDEX "pick_tasks_salesOrderId_idx" ON "pick_tasks"("salesOrderId");

-- CreateIndex
CREATE INDEX "pick_tasks_completedAt_idx" ON "pick_tasks"("completedAt");

-- CreateIndex
CREATE UNIQUE INDEX "packages_packageNumber_key" ON "packages"("packageNumber");

-- CreateIndex
CREATE INDEX "packages_salesOrderId_idx" ON "packages"("salesOrderId");

-- CreateIndex
CREATE INDEX "packages_warehouseId_status_idx" ON "packages"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "package_items_packageId_idx" ON "package_items"("packageId");

-- CreateIndex
CREATE INDEX "package_items_salesOrderLineId_idx" ON "package_items"("salesOrderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_shipmentNumber_key" ON "shipments"("shipmentNumber");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_awbNumber_key" ON "shipments"("awbNumber");

-- CreateIndex
CREATE INDEX "shipments_warehouseId_status_idx" ON "shipments"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "shipments_salesOrderId_idx" ON "shipments"("salesOrderId");

-- CreateIndex
CREATE INDEX "shipments_manifestId_idx" ON "shipments"("manifestId");

-- CreateIndex
CREATE INDEX "shipments_courierId_status_idx" ON "shipments"("courierId", "status");

-- CreateIndex
CREATE INDEX "shipment_tracking_events_shipmentId_occurredAt_idx" ON "shipment_tracking_events"("shipmentId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_tracking_events_shipmentId_externalEventId_key" ON "shipment_tracking_events"("shipmentId", "externalEventId");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_manifests_manifestNumber_key" ON "dispatch_manifests"("manifestNumber");

-- CreateIndex
CREATE INDEX "dispatch_manifests_warehouseId_status_idx" ON "dispatch_manifests"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "dispatch_manifests_courierId_status_idx" ON "dispatch_manifests"("courierId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "rmas_rmaNumber_key" ON "rmas"("rmaNumber");

-- CreateIndex
CREATE INDEX "rmas_warehouseId_status_idx" ON "rmas"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "rmas_salesOrderId_idx" ON "rmas"("salesOrderId");

-- CreateIndex
CREATE INDEX "rma_lines_skuId_idx" ON "rma_lines"("skuId");

-- CreateIndex
CREATE UNIQUE INDEX "rma_lines_rmaId_lineNo_key" ON "rma_lines"("rmaId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_entryNumber_key" ON "journal_entries"("entryNumber");

-- CreateIndex
CREATE INDEX "journal_entries_type_entryDate_idx" ON "journal_entries"("type", "entryDate");

-- CreateIndex
CREATE INDEX "journal_entries_warehouseId_entryDate_idx" ON "journal_entries"("warehouseId", "entryDate");

-- CreateIndex
CREATE INDEX "journal_entries_referenceType_referenceId_idx" ON "journal_entries"("referenceType", "referenceId");

-- CreateIndex
CREATE INDEX "journal_entries_status_idx" ON "journal_entries"("status");

-- CreateIndex
CREATE INDEX "journal_lines_accountCode_idx" ON "journal_lines"("accountCode");

-- CreateIndex
CREATE UNIQUE INDEX "journal_lines_journalEntryId_lineNo_key" ON "journal_lines"("journalEntryId", "lineNo");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_keyPrefix_key" ON "api_keys"("keyPrefix");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_keyHash_key" ON "api_keys"("keyHash");

-- CreateIndex
CREATE INDEX "api_keys_system_isActive_idx" ON "api_keys"("system", "isActive");

-- CreateIndex
CREATE INDEX "webhook_endpoints_system_isActive_idx" ON "webhook_endpoints"("system", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_dedupeKey_key" ON "outbox_events"("dedupeKey");

-- CreateIndex
CREATE INDEX "outbox_events_status_availableAt_idx" ON "outbox_events"("status", "availableAt");

-- CreateIndex
CREATE INDEX "outbox_events_aggregateType_aggregateId_idx" ON "outbox_events"("aggregateType", "aggregateId");

-- CreateIndex
CREATE INDEX "outbox_events_eventType_createdAt_idx" ON "outbox_events"("eventType", "createdAt");

-- CreateIndex
CREATE INDEX "webhook_deliveries_status_nextAttemptAt_idx" ON "webhook_deliveries"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "webhook_deliveries_endpointId_status_idx" ON "webhook_deliveries"("endpointId", "status");

-- CreateIndex
CREATE INDEX "webhook_deliveries_deadLetteredAt_idx" ON "webhook_deliveries"("deadLetteredAt");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_deliveries_outboxEventId_endpointId_key" ON "webhook_deliveries"("outboxEventId", "endpointId");

-- CreateIndex
CREATE INDEX "webhook_delivery_attempts_startedAt_idx" ON "webhook_delivery_attempts"("startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_delivery_attempts_deliveryId_attemptNo_key" ON "webhook_delivery_attempts"("deliveryId", "attemptNo");

-- CreateIndex
CREATE INDEX "idempotency_logs_expiresAt_idx" ON "idempotency_logs"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_logs_principal_key_key" ON "idempotency_logs"("principal", "key");

-- CreateIndex
CREATE UNIQUE INDEX "integration_sync_states_system_resource_key" ON "integration_sync_states"("system", "resource");

-- CreateIndex
CREATE INDEX "audit_logs_occurredAt_idx" ON "audit_logs"("occurredAt");

-- CreateIndex
CREATE INDEX "audit_logs_entityType_entityId_idx" ON "audit_logs"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "audit_logs_userId_occurredAt_idx" ON "audit_logs"("userId", "occurredAt");

-- CreateIndex
CREATE INDEX "audit_logs_action_occurredAt_idx" ON "audit_logs"("action", "occurredAt");

-- CreateIndex
CREATE INDEX "audit_logs_warehouseId_occurredAt_idx" ON "audit_logs"("warehouseId", "occurredAt");

-- CreateIndex
CREATE INDEX "labor_logs_userId_startedAt_idx" ON "labor_logs"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "labor_logs_warehouseId_activity_startedAt_idx" ON "labor_logs"("warehouseId", "activity", "startedAt");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_defaultWarehouseId_fkey" FOREIGN KEY ("defaultWarehouseId") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_warehouses" ADD CONSTRAINT "user_warehouses_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_warehouses" ADD CONSTRAINT "user_warehouses_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "zones" ADD CONSTRAINT "zones_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bins" ADD CONSTRAINT "bins_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bins" ADD CONSTRAINT "bins_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "zones"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "putaway_rules" ADD CONSTRAINT "putaway_rules_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "putaway_rules" ADD CONSTRAINT "putaway_rules_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "sku_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "putaway_rules" ADD CONSTRAINT "putaway_rules_targetZoneId_fkey" FOREIGN KEY ("targetZoneId") REFERENCES "zones"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_categories" ADD CONSTRAINT "sku_categories_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "sku_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skus" ADD CONSTRAINT "skus_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "sku_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_barcodes" ADD CONSTRAINT "sku_barcodes_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_suppliers" ADD CONSTRAINT "sku_suppliers_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_suppliers" ADD CONSTRAINT "sku_suppliers_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_warehouse_settings" ADD CONSTRAINT "sku_warehouse_settings_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_warehouse_settings" ADD CONSTRAINT "sku_warehouse_settings_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_warehouse_settings" ADD CONSTRAINT "sku_warehouse_settings_defaultPickBinId_fkey" FOREIGN KEY ("defaultPickBinId") REFERENCES "bins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sku_warehouse_settings" ADD CONSTRAINT "sku_warehouse_settings_preferredZoneId_fkey" FOREIGN KEY ("preferredZoneId") REFERENCES "zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batches" ADD CONSTRAINT "batches_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batches" ADD CONSTRAINT "batches_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serial_numbers" ADD CONSTRAINT "serial_numbers_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serial_numbers" ADD CONSTRAINT "serial_numbers_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serial_numbers" ADD CONSTRAINT "serial_numbers_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serial_numbers" ADD CONSTRAINT "serial_numbers_binId_fkey" FOREIGN KEY ("binId") REFERENCES "bins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serial_numbers" ADD CONSTRAINT "serial_numbers_goodsReceiptLineId_fkey" FOREIGN KEY ("goodsReceiptLineId") REFERENCES "goods_receipt_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serial_numbers" ADD CONSTRAINT "serial_numbers_salesOrderLineId_fkey" FOREIGN KEY ("salesOrderLineId") REFERENCES "sales_order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "serial_numbers" ADD CONSTRAINT "serial_numbers_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_listings" ADD CONSTRAINT "channel_listings_salesChannelId_fkey" FOREIGN KEY ("salesChannelId") REFERENCES "sales_channels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_listings" ADD CONSTRAINT "channel_listings_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "system_settings" ADD CONSTRAINT "system_settings_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_receivingBinId_fkey" FOREIGN KEY ("receivingBinId") REFERENCES "bins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_goodsReceiptId_fkey" FOREIGN KEY ("goodsReceiptId") REFERENCES "goods_receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId") REFERENCES "purchase_order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_qcById_fkey" FOREIGN KEY ("qcById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_goodsReceiptLineId_fkey" FOREIGN KEY ("goodsReceiptLineId") REFERENCES "goods_receipt_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_fromBinId_fkey" FOREIGN KEY ("fromBinId") REFERENCES "bins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_suggestedBinId_fkey" FOREIGN KEY ("suggestedBinId") REFERENCES "bins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_actualBinId_fkey" FOREIGN KEY ("actualBinId") REFERENCES "bins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_binId_fkey" FOREIGN KEY ("binId") REFERENCES "bins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_binId_fkey" FOREIGN KEY ("binId") REFERENCES "bins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_serialNumberId_fkey" FOREIGN KEY ("serialNumberId") REFERENCES "serial_numbers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_performedById_fkey" FOREIGN KEY ("performedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_allocations" ADD CONSTRAINT "stock_allocations_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_allocations" ADD CONSTRAINT "stock_allocations_salesOrderLineId_fkey" FOREIGN KEY ("salesOrderLineId") REFERENCES "sales_order_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_allocations" ADD CONSTRAINT "stock_allocations_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_allocations" ADD CONSTRAINT "stock_allocations_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_allocations" ADD CONSTRAINT "stock_allocations_binId_fkey" FOREIGN KEY ("binId") REFERENCES "bins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_layers" ADD CONSTRAINT "cost_layers_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_layers" ADD CONSTRAINT "cost_layers_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_layers" ADD CONSTRAINT "cost_layers_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_layers" ADD CONSTRAINT "cost_layers_goodsReceiptLineId_fkey" FOREIGN KEY ("goodsReceiptLineId") REFERENCES "goods_receipt_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_valuations" ADD CONSTRAINT "inventory_valuations_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_valuations" ADD CONSTRAINT "inventory_valuations_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_fromWarehouseId_fkey" FOREIGN KEY ("fromWarehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_toWarehouseId_fkey" FOREIGN KEY ("toWarehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "stock_transfers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_fromBinId_fkey" FOREIGN KEY ("fromBinId") REFERENCES "bins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_toBinId_fkey" FOREIGN KEY ("toBinId") REFERENCES "bins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_stockCountId_fkey" FOREIGN KEY ("stockCountId") REFERENCES "stock_counts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_binId_fkey" FOREIGN KEY ("binId") REFERENCES "bins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_countedById_fkey" FOREIGN KEY ("countedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requisitions" ADD CONSTRAINT "purchase_requisitions_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requisitions" ADD CONSTRAINT "purchase_requisitions_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requisitions" ADD CONSTRAINT "purchase_requisitions_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requisitions" ADD CONSTRAINT "purchase_requisitions_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requisition_lines" ADD CONSTRAINT "purchase_requisition_lines_requisitionId_fkey" FOREIGN KEY ("requisitionId") REFERENCES "purchase_requisitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_requisition_lines" ADD CONSTRAINT "purchase_requisition_lines_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_salesChannelId_fkey" FOREIGN KEY ("salesChannelId") REFERENCES "sales_channels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_preferredCourierId_fkey" FOREIGN KEY ("preferredCourierId") REFERENCES "couriers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "sales_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pick_waves" ADD CONSTRAINT "pick_waves_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pick_waves" ADD CONSTRAINT "pick_waves_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pick_tasks" ADD CONSTRAINT "pick_tasks_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pick_tasks" ADD CONSTRAINT "pick_tasks_waveId_fkey" FOREIGN KEY ("waveId") REFERENCES "pick_waves"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pick_tasks" ADD CONSTRAINT "pick_tasks_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pick_tasks" ADD CONSTRAINT "pick_tasks_salesOrderLineId_fkey" FOREIGN KEY ("salesOrderLineId") REFERENCES "sales_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pick_tasks" ADD CONSTRAINT "pick_tasks_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "stock_allocations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pick_tasks" ADD CONSTRAINT "pick_tasks_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pick_tasks" ADD CONSTRAINT "pick_tasks_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pick_tasks" ADD CONSTRAINT "pick_tasks_binId_fkey" FOREIGN KEY ("binId") REFERENCES "bins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pick_tasks" ADD CONSTRAINT "pick_tasks_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_packedById_fkey" FOREIGN KEY ("packedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_items" ADD CONSTRAINT "package_items_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "packages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_items" ADD CONSTRAINT "package_items_salesOrderLineId_fkey" FOREIGN KEY ("salesOrderLineId") REFERENCES "sales_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_items" ADD CONSTRAINT "package_items_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_items" ADD CONSTRAINT "package_items_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_items" ADD CONSTRAINT "package_items_serialNumberId_fkey" FOREIGN KEY ("serialNumberId") REFERENCES "serial_numbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_courierId_fkey" FOREIGN KEY ("courierId") REFERENCES "couriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_manifestId_fkey" FOREIGN KEY ("manifestId") REFERENCES "dispatch_manifests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_tracking_events" ADD CONSTRAINT "shipment_tracking_events_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_manifests" ADD CONSTRAINT "dispatch_manifests_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_manifests" ADD CONSTRAINT "dispatch_manifests_courierId_fkey" FOREIGN KEY ("courierId") REFERENCES "couriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_manifests" ADD CONSTRAINT "dispatch_manifests_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_manifests" ADD CONSTRAINT "dispatch_manifests_handedOverById_fkey" FOREIGN KEY ("handedOverById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rmas" ADD CONSTRAINT "rmas_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rmas" ADD CONSTRAINT "rmas_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "sales_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rmas" ADD CONSTRAINT "rmas_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rmas" ADD CONSTRAINT "rmas_authorizedById_fkey" FOREIGN KEY ("authorizedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rma_lines" ADD CONSTRAINT "rma_lines_rmaId_fkey" FOREIGN KEY ("rmaId") REFERENCES "rmas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rma_lines" ADD CONSTRAINT "rma_lines_salesOrderLineId_fkey" FOREIGN KEY ("salesOrderLineId") REFERENCES "sales_order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rma_lines" ADD CONSTRAINT "rma_lines_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rma_lines" ADD CONSTRAINT "rma_lines_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rma_lines" ADD CONSTRAINT "rma_lines_serialNumberId_fkey" FOREIGN KEY ("serialNumberId") REFERENCES "serial_numbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rma_lines" ADD CONSTRAINT "rma_lines_inspectedById_fkey" FOREIGN KEY ("inspectedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rma_lines" ADD CONSTRAINT "rma_lines_restockBinId_fkey" FOREIGN KEY ("restockBinId") REFERENCES "bins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rma_lines" ADD CONSTRAINT "rma_lines_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "journal_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_skuId_fkey" FOREIGN KEY ("skuId") REFERENCES "skus"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_outboxEventId_fkey" FOREIGN KEY ("outboxEventId") REFERENCES "outbox_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_endpointId_fkey" FOREIGN KEY ("endpointId") REFERENCES "webhook_endpoints"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_replayedById_fkey" FOREIGN KEY ("replayedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_delivery_attempts" ADD CONSTRAINT "webhook_delivery_attempts_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "webhook_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "labor_logs" ADD CONSTRAINT "labor_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "labor_logs" ADD CONSTRAINT "labor_logs_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ════════════════════════════════════════════════════════════════════════════
--  Hand-written database guarantees (not expressible in schema.prisma)
--  Kept in the init migration so every environment gets identical protection.
-- ════════════════════════════════════════════════════════════════════════════

-- ── 1. Append-only tables ───────────────────────────────────────────────────
-- stock_ledger and audit_logs are legal records: no UPDATE, DELETE or TRUNCATE,
-- not even for the table owner or from a buggy migration script.
CREATE OR REPLACE FUNCTION wms_reject_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on "%" is not allowed: the table is append-only', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stock_ledger_append_only
  BEFORE UPDATE OR DELETE ON "stock_ledger"
  FOR EACH ROW EXECUTE FUNCTION wms_reject_mutation();
CREATE TRIGGER stock_ledger_no_truncate
  BEFORE TRUNCATE ON "stock_ledger"
  FOR EACH STATEMENT EXECUTE FUNCTION wms_reject_mutation();

CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION wms_reject_mutation();
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION wms_reject_mutation();

-- ── 2. Stock integrity ──────────────────────────────────────────────────────
-- Stock can never go negative and cannot be allocated beyond what is on hand.
ALTER TABLE "stock_balances"
  ADD CONSTRAINT "stock_balances_qty_valid"
  CHECK ("qtyOnHand" >= 0 AND "qtyAllocated" >= 0 AND "qtyAllocated" <= "qtyOnHand");

ALTER TABLE "stock_ledger"
  ADD CONSTRAINT "stock_ledger_qty_change_nonzero" CHECK ("qtyChange" <> 0),
  ADD CONSTRAINT "stock_ledger_qty_after_nonneg"   CHECK ("qtyAfter" >= 0);

ALTER TABLE "stock_allocations"
  ADD CONSTRAINT "stock_allocations_qty_positive" CHECK ("qty" > 0);

ALTER TABLE "cost_layers"
  ADD CONSTRAINT "cost_layers_qty_valid"
  CHECK ("qtyReceived" > 0 AND "qtyRemaining" >= 0 AND "qtyRemaining" <= "qtyReceived");

ALTER TABLE "inventory_valuations"
  ADD CONSTRAINT "inventory_valuations_qty_nonneg" CHECK ("qtyOnHand" >= 0);

-- ── 3. Document quantity sanity ─────────────────────────────────────────────
ALTER TABLE "purchase_order_lines"
  ADD CONSTRAINT "purchase_order_lines_qty_valid"
  CHECK ("qtyOrdered" > 0 AND "qtyReceived" >= 0 AND "qtyCancelled" >= 0);

ALTER TABLE "goods_receipt_lines"
  ADD CONSTRAINT "goods_receipt_lines_qty_valid"
  CHECK (
    "qtyReceived" > 0
    AND "qtyPassed" >= 0 AND "qtyDamaged" >= 0 AND "qtyQuarantined" >= 0
    AND "qtyPassed" + "qtyDamaged" + "qtyQuarantined" <= "qtyReceived"
  );

ALTER TABLE "sales_order_lines"
  ADD CONSTRAINT "sales_order_lines_qty_valid"
  CHECK (
    "qtyOrdered" > 0
    AND "qtyAllocated" >= 0 AND "qtyPicked" >= 0 AND "qtyPacked" >= 0
    AND "qtyShipped" >= 0 AND "qtyCancelled" >= 0
  );

ALTER TABLE "pick_tasks"
  ADD CONSTRAINT "pick_tasks_qty_valid"
  CHECK ("qtyToPick" > 0 AND "qtyPicked" >= 0 AND "qtyShort" >= 0 AND "qtyPicked" + "qtyShort" <= "qtyToPick");

ALTER TABLE "stock_transfer_lines"
  ADD CONSTRAINT "stock_transfer_lines_qty_valid"
  CHECK ("qtyRequested" > 0 AND "qtyShipped" >= 0 AND "qtyReceived" >= 0);

ALTER TABLE "stock_transfers"
  ADD CONSTRAINT "stock_transfers_distinct_warehouses" CHECK ("fromWarehouseId" <> "toWarehouseId");

-- ── 4. Master-data sanity ───────────────────────────────────────────────────
ALTER TABLE "batches"
  ADD CONSTRAINT "batches_expiry_after_manufacture"
  CHECK ("expiryDate" IS NULL OR "manufactureDate" IS NULL OR "expiryDate" >= "manufactureDate");

ALTER TABLE "skus"
  ADD CONSTRAINT "skus_shelf_life_positive"
  CHECK ("shelfLifeDays" IS NULL OR "shelfLifeDays" > 0),
  ADD CONSTRAINT "skus_costs_nonneg" CHECK ("standardCost" >= 0 AND "listPrice" >= 0);

ALTER TABLE "sales_channels"
  ADD CONSTRAINT "sales_channels_atp_share_range" CHECK ("atpSharePercent" BETWEEN 0 AND 100);

ALTER TABLE "webhook_endpoints"
  ADD CONSTRAINT "webhook_endpoints_limits_valid" CHECK ("maxAttempts" >= 1 AND "timeoutMs" > 0);

-- One default batch per non-batch-tracked SKU, one primary barcode, one
-- preferred supplier, one default warehouse per user.
CREATE UNIQUE INDEX "batches_one_default_per_sku"
  ON "batches" ("skuId") WHERE "isDefault";
CREATE UNIQUE INDEX "sku_barcodes_one_primary_per_sku"
  ON "sku_barcodes" ("skuId") WHERE "isPrimary";
CREATE UNIQUE INDEX "sku_suppliers_one_preferred_per_sku"
  ON "sku_suppliers" ("skuId") WHERE "isPreferred";
CREATE UNIQUE INDEX "user_warehouses_one_default_per_user"
  ON "user_warehouses" ("userId") WHERE "isDefault";

-- Hot-path partial indexes for the workers and queues.
CREATE INDEX "outbox_events_pending_idx"
  ON "outbox_events" ("availableAt") WHERE "status" = 'PENDING';
CREATE INDEX "webhook_deliveries_due_idx"
  ON "webhook_deliveries" ("nextAttemptAt") WHERE "status" IN ('PENDING', 'RETRYING');
CREATE INDEX "stock_balances_available_idx"
  ON "stock_balances" ("warehouseId", "skuId") WHERE "status" = 'AVAILABLE' AND "qtyOnHand" > "qtyAllocated";

-- ── 5. Journals must balance ────────────────────────────────────────────────
ALTER TABLE "journal_lines"
  ADD CONSTRAINT "journal_lines_one_side_only"
  CHECK ("debit" >= 0 AND "credit" >= 0 AND NOT ("debit" > 0 AND "credit" > 0));

-- Deferred to COMMIT so a journal's lines can be inserted one at a time inside
-- the same transaction; the entry as a whole must have debits = credits.
CREATE OR REPLACE FUNCTION wms_assert_journal_balanced() RETURNS trigger AS $$
DECLARE
  diff numeric;
BEGIN
  SELECT COALESCE(SUM("debit"), 0) - COALESCE(SUM("credit"), 0)
    INTO diff
    FROM "journal_lines"
   WHERE "journalEntryId" = NEW."journalEntryId";

  IF diff <> 0 THEN
    RAISE EXCEPTION 'Journal entry % is unbalanced by %', NEW."journalEntryId", diff
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT OR UPDATE ON "journal_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION wms_assert_journal_balanced();
